import type { CandidateProfile } from '@asterick/shared';
import { profileBrief } from './browser-agent.js';
import type { GroqMessage } from './groq.js';
import { runToolLoop, type LoopEvent, type LoopResult, type ToolDef } from './loop.js';
import type { MemoryStore } from './memory.js';
import { modelFor } from './registry.js';
import type { RoleLlm } from './router.js';
import type { SkillLibrary } from './skills.js';

export type ChatDeps = {
  /** File name of the resume stored in the app (the browser agent attaches it), if any. */
  resumeFileName?: string;
  llm: RoleLlm;
  chatId: string;
  memory: MemoryStore;
  skills: SkillLibrary;
  profile: CandidateProfile;
  /** Domain tools supplied by the API (search jobs, tracker, browser agent, web search...). */
  tools: ToolDef[];
  today?: Date;
  onEvent?: (event: LoopEvent) => void;
  onApproval?: (id: string, action: string, detail: string) => Promise<boolean>;
  signal?: AbortSignal;
};

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });

/** Memory + skill tools every chat gets (Claude Code-style: remember, recall, skills). */
export function coreChatTools(deps: Pick<ChatDeps, 'chatId' | 'memory' | 'skills'>): ToolDef[] {
  return [
    {
      name: 'remember',
      description: 'Save a durable note. scope global = true in every chat (user facts, preferences, rules); chat = this thread only (leads, decisions). Never store secrets.',
      parameters: obj({ note: { type: 'string' }, scope: { type: 'string', enum: ['global', 'chat'] } }, ['note', 'scope']),
      run: async args => {
        const note = String(args.note);
        if (/password|otp|api[_ -]?key|secret|cvv|aadhaar|pan card/i.test(note)) return { text: 'Refused: memory must not contain secrets or ID numbers.', isError: true };
        return { text: `Saved: ${await deps.memory.remember(note, args.scope === 'global' ? 'global' : 'chat', deps.chatId)}` };
      },
    },
    {
      name: 'read_memory', description: 'Read the full global or chat memory file.', parameters: obj({ scope: { type: 'string', enum: ['global', 'chat'] } }, ['scope']),
      run: async args => ({ text: (args.scope === 'global' ? await deps.memory.readGlobal() : await deps.memory.readChat(deps.chatId)) || '(empty)' }),
    },
    {
      name: 'load_skill', description: 'Load a skill playbook by name.', parameters: obj({ name: { type: 'string' } }, ['name']),
      run: async args => {
        const skill = await deps.skills.get(String(args.name));
        return skill ? { text: skill.body } : { text: `No skill "${String(args.name)}". Available:\n${await deps.skills.index()}`, isError: true };
      },
    },
  ];
}

export async function chatSystemPrompt(deps: Pick<ChatDeps, 'chatId' | 'memory' | 'skills' | 'profile' | 'today' | 'resumeFileName'>): Promise<string> {
  const [globalMemory, chatMemory, skillIndex] = await Promise.all([deps.memory.readGlobal(), deps.memory.readChat(deps.chatId), deps.skills.index()]);
  const today = (deps.today ?? new Date()).toISOString().slice(0, 10);
  return `You are Asterick, the user's job-search copilot. Today is ${today}.
You can find fresh jobs from company career APIs, search the web, score fit, track applications, draft messages, and launch the browser agent to fill applications in the user's Chrome.

WORKING STYLE
- Be direct and honest about fit; a role asking 2+ more years than the user has is a long shot.
- Use tools, not guesses. Never invent postings, people, emails or numbers. Cite job links.
- remember saves durable facts (global = about the user, chat = this thread). Keep notes short.
- Ask before anything outward-facing (submitting, sending).
- Never say you launched, applied, sent, saved, updated or scheduled something unless you called the tool in THIS turn and it succeeded. To fill or submit an application you MUST call apply_with_browser. If you only intend to, say "I can…" and ask.
- Keep replies concise.

OUTPUT (GitHub markdown)
- Lead with the answer or count.
- Jobs: no tables. Emit a fenced block with job ids from tool results (the [xxxx] values), one per line, max 12; the UI renders cards. Then 1–3 bullets of commentary.
  \`\`\`jobs
  9d1b9877213d
  \`\`\`
- Tables only for small comparisons (≤ 6 rows, ≤ 5 columns). Use [label](url) links, never raw URLs or google.com/search links. Bold sparingly.

SKILLS (call load_skill when relevant)
${skillIndex || '(none)'}

RESUME: ${deps.resumeFileName ? `${deps.resumeFileName} (uploaded automatically by apply_with_browser — never ask the user for it)` : 'none — ask user to upload in Profile'}

PROFILE
${profileBrief(deps.profile, { compact: true }) || '(no resume uploaded yet — ask user to upload one in Profile)'}

GLOBAL MEMORY
${globalMemory.slice(0, 2000) || '(empty)'}

THIS CHAT MEMORY
${chatMemory.slice(0, 1400) || '(empty)'}`;
}

export async function runChatTurn(history: GroqMessage[], deps: ChatDeps, maxSteps = 12): Promise<LoopResult & { system: string; tools: ToolDef[] }> {
  const config = modelFor('chat');
  const system = await chatSystemPrompt(deps);
  const tools = [...coreChatTools(deps), ...deps.tools];
  const run = (messages: GroqMessage[], steps: number) => runToolLoop({
    llm: deps.llm, system, messages, tools, maxSteps: steps,
    maxTokens: config.params.maxTokens, temperature: config.params.temperature, reasoningEffort: config.params.reasoningEffort,
    maxImages: 0, staleToolChars: 800,
    ...(deps.onEvent ? { onEvent: deps.onEvent } : {}),
    ...(deps.onApproval ? { onApproval: deps.onApproval } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  let result = await run(history, maxSteps);
  // Claim check: models sometimes *say* they did something without calling the tool.
  // Verify against the tools actually called this turn and send it back once to fix it.
  const turnTools = new Set(result.messages.slice(history.length)
    .flatMap(message => message.role === 'assistant' ? (message.tool_calls ?? []).map(call => call.function.name) : []));
  const unbacked = unbackedClaims(result.finalText, turnTools);
  if (result.stopped === 'done' && unbacked.length && result.steps < maxSteps) {
    // The reply that made the unbacked claim was already shown live: take it off the screen first.
    if (result.finalMessageId) deps.onEvent?.({ type: 'text_reset', messageId: result.finalMessageId });
    deps.onEvent?.({ type: 'text', text: `↺ Self-check: claimed "${unbacked.join(', ')}" without calling the tool — correcting.` });
    const nudge: GroqMessage = { role: 'user', content: `[system check] Your last reply claims an action (${unbacked.join(', ')}) but you did not call the required tool in this turn. Either call the tool now, or rewrite your reply so it does not claim the action. Do not mention this check.` };
    result = await run([...result.messages, nudge], Math.max(2, maxSteps - result.steps));
  }
  return { ...result, system, tools };
}

/** Phrases that claim an action, and the tool(s) that must have been called for the claim to be true. */
const CLAIMS: Array<{ label: string; pattern: RegExp; tools: string[] }> = [
  { label: 'apply/launch agent', pattern: /\b(launch(ing|ed)?|start(ing|ed)|open(ing|ed)) (the )?(browser|agent|application)|\bi('ve| have)? (applied|submitted)\b|\bapplying now\b/i, tools: ['apply_with_browser'] },
  { label: 'status update', pattern: /\b(marked|updated|moved) (it|them|the job|these|those|\w+ jobs?) (as|to)\b/i, tools: ['update_job'] },
  { label: 'memory save', pattern: /\bi('ve| have)? (saved|noted|remembered)\b|\bsaved (this|that) to memory\b/i, tools: ['remember'] },
  { label: 'job search', pattern: /\bi (searched|scanned|looked through) \d|\bfound \d+ (new |fresh )?(jobs|roles|postings)\b/i, tools: ['search_jobs', 'list_jobs', 'web_search', 'sync_job_alerts'] },
];
export function unbackedClaims(text: string, toolsCalled: Set<string>): string[] {
  return CLAIMS.filter(claim => claim.pattern.test(text) && !claim.tools.some(tool => toolsCalled.has(tool))).map(claim => claim.label);
}

/** Compress an old chat into memory bullets so long chats stay cheap (run when history grows). */
export async function summarizeIntoMemory(llm: RoleLlm, history: GroqMessage[]): Promise<string> {
  const config = modelFor('memory_summarize');
  const transcript = history
    .filter(message => message.role === 'user' || message.role === 'assistant')
    .map(message => `${message.role}: ${typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? message.content.map(part => part.type === 'text' ? part.text : '[image]').join(' ') : ''}`)
    .join('\n').slice(-12_000);
  const response = await llm.chat({
    max_completion_tokens: config.params.maxTokens,
    messages: [
      { role: 'system', content: 'Summarise this job-search conversation into at most 8 terse markdown bullets: decisions, companies/roles in play with status, pending follow-ups with dates, user preferences learned. No filler.' },
      { role: 'user', content: transcript },
    ],
  });
  return response.choices[0]?.message.content?.trim() ?? '';
}
