import type { GroqFunctionTool, GroqMessage, GroqRequest, GroqToolCall } from './groq.js';
import { PAGE_DIFF_PREFIX, REF_SOURCE } from '@asterick/shared';
import type { RoleLlm } from './router.js';

export type ToolOutput = { text: string; image?: string; images?: string[]; isError?: boolean };

export type ToolDef = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Return a human-readable description if this call needs user approval, else null. */
  needsApproval?: (args: Record<string, unknown>) => string | null | Promise<string | null>;
  run: (args: Record<string, unknown>, context: { signal?: AbortSignal | undefined }) => Promise<ToolOutput>;
};

export type LoopEvent =
  /** Live typing: a few more characters of the reply identified by `messageId`. */
  | { type: 'text_delta'; messageId: string; delta: string; /** Set on replayed history: `delta` is the whole text so far, so replace instead of append. */ full?: boolean }
  /** The live text for `messageId` is void (retry or self-correction): clear it from the screen. */
  | { type: 'text_reset'; messageId: string }
  /** The model has started writing a tool call; arguments are not complete yet. */
  | { type: 'tool_call_start'; id: string; name: string }
  /** The finished text of one reply. `messageId` matches the deltas that built it up. */
  | { type: 'text'; text: string; messageId?: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; text: string; hasImage: boolean }
  | { type: 'approval_request'; id: string; action: string; detail: string }
  | { type: 'usage'; promptTokens: number; completionTokens: number };

export type LoopOptions = {
  /** Router handle for a role: Groq or local, with automatic fallback. */
  llm: RoleLlm;
  system: string;
  messages: GroqMessage[];
  tools: ToolDef[];
  maxSteps: number;
  maxTokens: number;
  temperature?: number;
  reasoningEffort?: GroqRequest['reasoning_effort'];
  /** Groq accepts at most 3 images/request on qwen; keep fewer to save tokens. */
  maxImages?: number;
  /** Older tool outputs are cut to this many chars (context editing on our side). */
  staleToolChars?: number;
  /** Optional per-step filter so only tools relevant to the current page are sent. */
  selectTools?: (messages: GroqMessage[], allTools: ToolDef[]) => ToolDef[];
  onEvent?: (event: LoopEvent) => void;
  onApproval?: (id: string, action: string, detail: string) => Promise<boolean>;
  /** Lets the loop itself ask the user when the model is stuck (no progress for many steps). */
  askUser?: (question: string) => Promise<string>;
  signal?: AbortSignal;
};

export type LoopResult = { finalText: string; messages: GroqMessage[]; steps: number; stopped: 'done' | 'max_steps' | 'aborted'; /** Id of the reply that produced `finalText`. */ finalMessageId?: string };

export const toFunctionTools = (tools: ToolDef[]): GroqFunctionTool[] =>
  tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));

/** First line of a read_page result is "URL: <href>"; the element lines start with a ref like "k3x-12 ". */
const REF_LINE = new RegExp(`^\\s*${REF_SOURCE} `);
const isPageRead = (message: GroqMessage) => message.role === 'tool' && message.name === 'read_page';
const isPageDiff = (message: GroqMessage) => message.role === 'tool' && message.content.startsWith(PAGE_DIFF_PREFIX);

/**
 * Keep the newest `maxImages` screenshots and the newest tool outputs intact; shrink the rest.
 * Page reads: the newest FULL read stays whole (later "same page" diffs refer to it), older full
 * reads shrink to one line because the newer read replaces them.
 */
export function compactHistory(messages: GroqMessage[], maxImages: number, staleToolChars: number, keepRecentTools = 3): GroqMessage[] {
  let imagesKept = 0;
  let toolsKept = 0;
  let newestFullReadSeen = false;
  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i--) {
    const message = out[i];
    if (!message) continue;
    if (message.role === 'user' && Array.isArray(message.content)) {
      const content = message.content.map(part => {
        if (part.type !== 'image_url') return part;
        if (imagesKept < maxImages) { imagesKept++; return part; }
        return { type: 'text' as const, text: '[older screenshot removed to save tokens]' };
      });
      out[i] = { ...message, content };
    } else if (message.role === 'tool') {
      toolsKept++;
      if (isPageRead(message) && !isPageDiff(message) && message.content.startsWith('URL: ')) {
        if (newestFullReadSeen) {
          const url = message.content.match(/^URL: (\S+)/)?.[1] ?? 'unknown URL';
          const elements = message.content.split('\n').filter(line => REF_LINE.test(line)).length;
          out[i] = { ...message, content: `[earlier page read: ${url}, ${elements} elements]` };
        }
        newestFullReadSeen = true;
        continue; // the newest full read is never cut short
      }
      // Small "same page" diffs after the newest full read are kept whole as well.
      if (isPageDiff(message) && !newestFullReadSeen) continue;
      if (toolsKept > keepRecentTools && message.content.length > staleToolChars) {
        out[i] = { ...message, content: `${message.content.slice(0, staleToolChars)}… [truncated older output]` };
      }
    }
  }
  return out;
}

/** Groq says which tool and parameters it rejected ("parameters for tool X ... missing properties: 'ref'"): pass that on. */
export function describeMissing(errorText: string): string {
  const tool = errorText.match(/parameters for tool (\w+)/)?.[1];
  const list = errorText.match(/missing properties:\s*(.*)/)?.[1] ?? '';
  // Names sit between quotes, possibly JSON-escaped (\"ref\").
  const missing = [...list.matchAll(/(?<=['"])([A-Za-z_][\w.]*)(?=\\?['"])/g)].map(item => item[1]);
  if (!tool) return '';
  return ` The call to ${tool} ${missing.length ? `was missing the required parameter${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}` : 'did not match its schema'}.`;
}

function parseArgs(call: GroqToolCall): Record<string, unknown> | null {
  try {
    const value = JSON.parse(call.function.arguments || '{}') as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * Generic tool-use loop over Groq Chat Completions. The model calls tools until it
 * answers in plain text, a step cap is hit, or the run is aborted.
 */
export async function runToolLoop(options: LoopOptions): Promise<LoopResult> {
  const emit = options.onEvent ?? (() => {});
  const byName = new Map(options.tools.map(tool => [tool.name, tool]));
  const messages: GroqMessage[] = [...options.messages];

  let replyCount = 0;
  let malformedRetries = 0;
  // After one malformed streamed tool call, stream no more: plain calls are parsed more reliably.
  let streaming = true;
  let lastFailed = '';
  let repeatCount = 0;
  // Stuck detection: only looking (read/scroll/screenshot) without acting, or saying the same thing again.
  const OBSERVE = new Set(['read_page', 'screenshot', 'scroll', 'find', 'get_page_text', 'read_job', 'wait', 'tabs_list']);
  let idleSteps = 0;
  let nudged = false;
  const recentTexts: string[] = [];
  const recentActions: string[] = [];
  /** Signatures of the latest successful actions (not page reads), to notice going in circles. */
  const actionTrail: string[] = [];
  /** How many times in a row each page element has rejected an action. */
  const failuresByRef = new Map<string, number>();
  for (let step = 1; step <= options.maxSteps; step++) {
    if (options.signal?.aborted) return { finalText: '', messages, steps: step - 1, stopped: 'aborted' };
    const activeTools = options.selectTools ? options.selectTools(messages, options.tools) : options.tools;
    const request: Omit<GroqRequest, 'model'> = {
      messages: [{ role: 'system', content: options.system }, ...compactHistory(messages, options.maxImages ?? 1, options.staleToolChars ?? 600)],
      max_completion_tokens: options.maxTokens,
      ...(activeTools.length ? { tools: toFunctionTools(activeTools), tool_choice: 'auto' as const } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    };
    let response: Awaited<ReturnType<RoleLlm['chat']>>;
    // One id per model reply, so the screen can match live deltas to the finished text.
    const messageId = `m${++replyCount}_${step}`;
    try {
      response = await options.llm.chat(request, {
        signal: options.signal,
        ...(streaming ? { stream: {
          onTextDelta: delta => emit({ type: 'text_delta', messageId, delta }),
          onToolCallStart: call => emit({ type: 'tool_call_start', id: call.id, name: call.name }),
          onReset: () => emit({ type: 'text_reset', messageId }),
        } } : {}),
      });
    }
    catch (error) {
      if (options.signal?.aborted) return { finalText: '', messages, steps: step - 1, stopped: 'aborted' };
      // Groq rejects tool calls it can't parse (400 tool_use_failed). Don't kill the run:
      // tell the model what went wrong and let it try again (bounded).
      const text = error instanceof Error ? error.message : String(error);
      // Groq phrases these differently: unparseable JSON ("tool_use_failed"), a wrong argument shape, or
      // a tool name that does not exist ("attempted to call tool 'selectcondition' which was not in request.tools").
      if (/tool_use_failed|Failed to call a function|tool call validation failed|not in request\.tools/i.test(text) && malformedRetries < 2) {
        malformedRetries++;
        if (streaming) { streaming = false; emit({ type: 'text_reset', messageId }); }
        const sample = text.match(/failed_generation"?\s*:\s*"([\s\S]{0,300})/)?.[1] ?? '';
        const unknownTool = text.match(/attempted to call tool '([^']+)'/)?.[1];
        // Name the real tools, so a mangled name ("selectcondition" for select_option) gets corrected, not repeated.
        const problem = unknownTool
          ? `There is no tool called "${unknownTool}". The tools you can call are: ${activeTools.map(tool => tool.name).join(', ')}. Pick the right one and call it again.`
          : `Your last tool call could not be parsed${sample ? ` (it started: ${sample.slice(0, 160)})` : ''}. Call the tool again with arguments as a single valid JSON object.${describeMissing(text)} For fill_form use {"fields":[{"ref":"r1","value":"..."}]}.`;
        emit({ type: 'text', text: `↺ The model made an invalid tool call${unknownTool ? ` ("${unknownTool}")` : ''}; asking it to retry.` });
        messages.push({ role: 'user', content: `[system] ${problem} Keep it short.` });
        step--;
        continue;
      }
      throw error;
    }
    // Stopped while the model was thinking: never execute the tool calls it just returned.
    if (options.signal?.aborted) return { finalText: '', messages, steps: step - 1, stopped: 'aborted' };
    emit({ type: 'usage', promptTokens: response.usage?.prompt_tokens ?? 0, completionTokens: response.usage?.completion_tokens ?? 0 });
    const message = response.choices[0]?.message;
    if (!message) throw new Error('Groq returned no choices.');
    const calls = message.tool_calls ?? [];
    if (message.content) emit({ type: 'text', text: message.content, messageId });
    messages.push({ role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) return { finalText: message.content ?? '', messages, steps: step, stopped: 'done', finalMessageId: messageId };

    const said = (message.content ?? '').trim().slice(0, 160);
    const repeatedText = said.length > 20 && recentTexts.filter(text => text === said).length >= 2;
    if (said) { recentTexts.push(said); if (recentTexts.length > 6) recentTexts.shift(); }
    if (calls.every(call => OBSERVE.has(call.function.name))) idleSteps++; else idleSteps = 0;
    for (const call of calls) { recentActions.push(`${call.function.name} ${call.function.arguments.slice(0, 60)}`); if (recentActions.length > 8) recentActions.shift(); }
    if ((idleSteps >= 10 || (repeatedText && nudged)) && options.askUser) {
      const question = [
        "**I seem to be stuck.** I've been looking at the page without making progress.",
        said ? `My last note: _${said}_` : '',
        `Last actions: ${recentActions.slice(-5).map(action => `\`${action.trim()}\``).join(', ')}`,
        'What should I do?',
        '1) Keep trying a different way (take a screenshot and click the main button)',
        '2) Skip this job and stop',
        'Or type an instruction (e.g. "click Apply", "the form is behind Sign In").',
      ].filter(Boolean).join('\n');
      emit({ type: 'text', text: '⏸ Stuck: asking you what to do.' });
      const reply = (await options.askUser(question)).trim();
      if (options.signal?.aborted) return { finalText: '', messages, steps: step, stopped: 'aborted' };
      if (!reply || reply === '2' || /^(stop|skip)/i.test(reply)) {
        for (const call of calls) messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: 'Not run: the user chose to stop.' });
        return { finalText: 'status: blocked — stuck; the user chose to stop.', messages, steps: step, stopped: 'done' };
      }
      for (const call of calls) messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: 'Not run: paused to ask the user.' });
      messages.push({ role: 'user', content: reply === '1' ? '[user] Try a different approach: take ONE screenshot, then click the most relevant button/link (e.g. Apply). Do not just scroll or re-read.' : `[user] ${reply}` });
      idleSteps = 0; nudged = false; recentTexts.length = 0;
      continue;
    }
    if ((idleSteps >= 6 || repeatedText) && !nudged) {
      nudged = true;
      for (const call of calls) messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: 'Not run: you are repeating yourself.' });
      messages.push({ role: 'user', content: '[system] You have only been observing (read/scroll/screenshot) without progress. Stop scrolling. Either act (click the main button, e.g. Apply; navigate) or call ask_user describing what you see with numbered options.' });
      continue;
    }
    if (idleSteps >= 14) return { finalText: 'status: blocked — no progress after many steps.', messages, steps: step, stopped: 'done' };

    const images: Array<{ name: string; url: string }> = [];
    for (const call of calls) {
      const tool = byName.get(call.function.name);
      const args = parseArgs(call);
      emit({ type: 'tool_call', id: call.id, name: call.function.name, args: args ?? call.function.arguments });
      let output: ToolOutput;
      // Every tool_call id still needs a tool message (Groq 400s otherwise), but after Stop
      // the remaining calls of a parallel batch must not touch the browser.
      if (options.signal?.aborted) output = { text: 'Not run: the user stopped the agent.', isError: true };
      else if (!tool) output = { text: `Unknown tool "${call.function.name}". Available: ${[...byName.keys()].join(', ')}`, isError: true };
      else if (!args) output = { text: 'Arguments were not valid JSON. Re-issue the call with a JSON object.', isError: true };
      else {
        const approval = (await tool.needsApproval?.(args)) ?? null;
        let approved = true;
        if (approval) {
          emit({ type: 'approval_request', id: call.id, action: tool.name, detail: approval });
          approved = options.onApproval ? await options.onApproval(call.id, tool.name, approval) : false;
        }
        if (!approved) output = { text: 'The user declined this action. Do not retry it; ask the user or choose another step.', isError: true };
        else {
          try { output = await tool.run(args, { signal: options.signal }); }
          catch (error) { output = { text: `Tool error: ${error instanceof Error ? error.message : String(error)}`, isError: true }; }
        }
      }
      // Loop breaker: the same failing call again and again (a weaker model once repeated one 27×).
      const signature = `${call.function.name}:${JSON.stringify(args ?? call.function.arguments)}`;
      // Circle breaker: successful actions that only alternate (Back, Next, Back, Next…) make no
      // progress either, and nothing above catches them because each call "works".
      if (!output.isError && !OBSERVE.has(call.function.name)) {
        actionTrail.push(signature);
        if (actionTrail.length > 10) actionTrail.shift();
        const circling = (length: number) => actionTrail.length >= length && new Set(actionTrail.slice(-length)).size <= 2;
        if (circling(10)) {
          emit({ type: 'text', text: 'Stopped: the same two actions kept repeating without progress.' });
          messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: output.text || '(no output)' });
          return { finalText: 'status: blocked — the same two actions kept repeating (for example Back and Next) without progress; needs the user.', messages, steps: step, stopped: 'done' };
        }
        if (circling(6)) {
          output = { ...output, text: `${output.text}\n[system] You are going in circles: your last 6 actions were the same one or two actions repeated. Stop. Call read_page with full: true to see every control on the page, then use a control you have not used yet (for example "Next" or "Review"), or call ask_user.` };
        }
      }
      // The same field failing again and again through different tools (form_input, then type, then
      // click…) is the same dead end as one repeated call: after 3 misses, send the model to the user.
      const targetRef = typeof args?.ref === 'string' ? args.ref : '';
      if (targetRef) {
        if (output.isError) {
          const misses = (failuresByRef.get(targetRef) ?? 0) + 1;
          failuresByRef.set(targetRef, misses);
          if (misses >= 3) output = { ...output, text: `${output.text}
[system] ${misses} attempts on ${targetRef} have failed. Do not try this field again with another tool. Use one of the options it offers, or call ask_user and explain what the field accepts.` };
        } else failuresByRef.delete(targetRef);
      }
      if (output.isError) { repeatCount = signature === lastFailed ? repeatCount + 1 : 1; lastFailed = signature; }
      else { repeatCount = 0; lastFailed = ''; }
      if (output.isError && repeatCount >= 2) {
        output = { ...output, text: `${output.text}\n[system] This exact call has now failed ${repeatCount} times. Do NOT repeat it. Use a different tool or approach (e.g. form_input / fill_form for normal fields), or ask_user.` };
      }
      emit({ type: 'tool_result', id: call.id, name: call.function.name, ok: !output.isError, text: output.text.slice(0, 2000), hasImage: Boolean(output.image) });
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: output.text || (output.image ? '[screenshot attached below]' : '(no output)') });
      if (output.isError && repeatCount >= 4) {
        emit({ type: 'text', text: `Stopped: the same action failed ${repeatCount} times in a row (${call.function.name}).` });
        return { finalText: `status: blocked — the same action (${call.function.name}) failed ${repeatCount} times in a row; needs a different approach or the user.`, messages, steps: step, stopped: 'done' };
      }
      if (output.image) images.push({ name: call.function.name, url: output.image });
    }
    // Groq tool messages are text-only, so screenshots ride along as a user turn.
    if (images.length) {
      messages.push({ role: 'user', content: [
        { type: 'text', text: `Screenshot from ${images.map(item => item.name).join(', ')} (current viewport):` },
        ...images.slice(-1).map(item => ({ type: 'image_url' as const, image_url: { url: item.url } })),
      ] });
    }
  }
  return { finalText: '', messages, steps: options.maxSteps, stopped: 'max_steps' };
}
