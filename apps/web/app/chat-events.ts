// Pure reducer for the live turn of a chat: one run event in, the next screen state out.
// It lives outside Chat.tsx so it can be unit-tested without a browser.
import type { Interaction, RunEvent } from './api';
import type { ToolCall, ToolStatus } from './ToolBlock';

export type Block =
  | { kind: 'text'; text: string; messageId?: string; finished: boolean }   // finished: the model has completed this reply
  | { kind: 'tools'; calls: ToolCall[] }
  | { kind: 'error'; text: string };
export type Usage = { promptTokens: number; completionTokens: number };
export type Pending = Interaction & { runId: string };
/** The in-flight turn of one chat. */
export type Live = { runId: string; blocks: Block[]; pending: Pending | null; note: string | null; usage: Usage | null; lastSeq: number };

export const newLive = (runId: string): Live => ({ runId, blocks: [], pending: null, note: null, usage: null, lastSeq: -1 });

/* ---------- block helpers (immutable; shared by history and the live turn) ---------- */
export const withCall = (blocks: Block[], call: ToolCall): Block[] => {
  if (blocks.some(block => block.kind === 'tools' && block.calls.some(item => item.id === call.id))) return blocks;
  const last = blocks[blocks.length - 1];
  if (last?.kind === 'tools') return [...blocks.slice(0, -1), { kind: 'tools', calls: [...last.calls, call] }];
  return [...blocks, { kind: 'tools', calls: [call] }];
};
const updateCall = (blocks: Block[], id: string, change: (call: ToolCall) => ToolCall): Block[] =>
  blocks.map(block => block.kind === 'tools' && block.calls.some(call => call.id === id)
    ? { kind: 'tools', calls: block.calls.map(call => call.id === id ? change(call) : call) }
    : block);
export const withResult = (blocks: Block[], id: string, status: ToolStatus, output: string, name?: string): Block[] => {
  if (!blocks.some(block => block.kind === 'tools' && block.calls.some(call => call.id === id))) return withCall(blocks, { id, name: name ?? 'tool', args: null, status, output });
  return updateCall(blocks, id, call => ({ ...call, status, output }));
};
/** A whole reply without a message id (old servers, saved history): skip blanks and exact repeats. */
export const withText = (blocks: Block[], value: string): Block[] => {
  const last = blocks[blocks.length - 1];
  return !value.trim() || (last?.kind === 'text' && last.text === value) ? blocks : [...blocks, { kind: 'text', text: value, finished: true }];
};
export const callsOf = (blocks: Block[]) => blocks.flatMap(block => block.kind === 'tools' ? block.calls : []);

const textIndex = (blocks: Block[], messageId: string) => blocks.findIndex(block => block.kind === 'text' && block.messageId === messageId);
const setTextAt = (blocks: Block[], index: number, change: (block: Extract<Block, { kind: 'text' }>) => Extract<Block, { kind: 'text' }>): Block[] =>
  blocks.map((block, position) => position === index && block.kind === 'text' ? change(block) : block);

function applyEvent(state: Live, event: RunEvent): Live {
  const { blocks } = state;
  switch (event.type) {
    case 'text_delta': {
      const at = textIndex(blocks, event.messageId);
      if (at < 0) return { ...state, note: null, blocks: [...blocks, { kind: 'text', text: event.delta, messageId: event.messageId, finished: false }] };
      // `full` is a replay of the whole text so far, so it replaces instead of appending.
      return { ...state, note: null, blocks: setTextAt(blocks, at, block => ({ ...block, text: event.full ? event.delta : block.text + event.delta })) };
    }
    case 'text_reset': {
      const at = textIndex(blocks, event.messageId);
      return at < 0 ? state : { ...state, blocks: blocks.filter((_, position) => position !== at) };
    }
    case 'text': {
      if (!event.messageId) return { ...state, note: null, blocks: withText(blocks, event.text) };
      const at = textIndex(blocks, event.messageId);
      if (at >= 0) return { ...state, note: null, blocks: setTextAt(blocks, at, block => ({ ...block, text: event.text, finished: true })) };
      return event.text.trim() ? { ...state, note: null, blocks: [...blocks, { kind: 'text', text: event.text, messageId: event.messageId, finished: true }] } : state;
    }
    case 'tool_call_start':
      return { ...state, note: null, blocks: withCall(blocks, { id: event.id, name: event.name, args: null, status: 'preparing', output: null }) };
    case 'tool_call': {
      const known = callsOf(blocks).some(call => call.id === event.id);
      return { ...state, note: null, blocks: known
        ? updateCall(blocks, event.id, call => ({ ...call, args: event.args ?? {}, status: 'running' }))
        : withCall(blocks, { id: event.id, name: event.name, args: event.args ?? {}, status: 'running', output: null }) };
    }
    case 'tool_result':
      return { ...state, note: null, blocks: withResult(blocks, event.id, event.ok ? 'ok' : 'error', event.text ?? '', event.name) };
    case 'log': return { ...state, note: event.message };
    case 'interaction': return { ...state, pending: { ...event.interaction, runId: state.runId } };
    case 'interaction_resolved': return { ...state, pending: null };
    case 'usage': return { ...state, usage: { promptTokens: (state.usage?.promptTokens ?? 0) + event.promptTokens, completionTokens: (state.usage?.completionTokens ?? 0) + event.completionTokens } };
    case 'error': return { ...state, blocks: [...blocks, { kind: 'error', text: event.message }] };
    default: return state;
  }
}

/** Apply one event. Events at or before `lastSeq` were already applied (stream replay, poll overlap) and are skipped. */
export function applyRunEvent(state: Live, event: RunEvent): Live {
  if (typeof event.seq === 'number' && event.seq <= state.lastSeq) return state;
  const next = applyEvent(state, event);
  return typeof event.seq === 'number' ? { ...next, lastSeq: event.seq } : next;
}
