import type { GroqMessage } from '@applyer/ai';

/**
 * Rules for the chat transcript kept on disk (data/memory/chats/<id>/messages.json).
 *
 * The file is the complete conversation and is never shortened. What the model receives is a
 * window of it (see `contextWindow`), and what the screen shows leaves out the agent's own
 * internal nudges (see `forView`).
 */
export type StoredMessage = GroqMessage & { internal?: true };
export type ViewMessage = StoredMessage & { queued?: true; runId?: string };

export const INTERRUPTED_NOTE = '(This message was interrupted before I could answer.)';

/** Nudges the agent loop writes to itself as "user" messages. They are not things the person typed. */
const INTERNAL_NUDGE = /^\[(system|system check|user)\]/;

/**
 * Add the person's new message to the transcript.
 * - Same text as an unanswered last message: it is a retry, so it is not added twice.
 * - Different text after an unanswered message: the earlier one is kept and marked as interrupted.
 */
export function appendUserMessage(transcript: StoredMessage[], text: string): StoredMessage[] {
  const next = [...transcript];
  const last = next.at(-1);
  if (last?.role === 'user' && !last.internal) {
    if (last.content === text) return next;
    next.push({ role: 'assistant', content: INTERRUPTED_NOTE });
  }
  next.push({ role: 'user', content: text });
  return next;
}

/** Flag the loop's self-addressed nudges so they are stored but never shown as "You". */
export function markInternal(messages: GroqMessage[]): StoredMessage[] {
  return messages.map(message => message.role === 'user' && typeof message.content === 'string' && INTERNAL_NUDGE.test(message.content)
    ? { ...message, internal: true as const } : message);
}

/** The model API rejects unknown fields, so the `internal` flag is removed before sending. */
export function forModel(messages: StoredMessage[]): GroqMessage[] {
  return messages.map(message => { const { internal: _internal, ...rest } = message as StoredMessage & { internal?: true }; return rest as GroqMessage; });
}

/** What the chat screen shows: everything except internal nudges. */
export function forView(messages: StoredMessage[]): StoredMessage[] {
  return messages.filter(message => !message.internal);
}

export const CONTEXT_LIMIT = 40;
export const CONTEXT_KEEP = 16;

/**
 * Decide where the model's window into the transcript starts.
 * Returns the new start index and the older messages that should be summarised into memory first
 * (empty when the window is still small enough). The window always starts on a user message so the
 * model never sees a tool result without the call that produced it.
 */
export function contextWindow(transcript: StoredMessage[], currentStart: number): { start: number; toSummarise: StoredMessage[] } {
  const from = Math.min(Math.max(0, currentStart), transcript.length);
  const window = transcript.slice(from);
  if (window.length <= CONTEXT_LIMIT) return { start: from, toSummarise: [] };
  let cut = window.length - CONTEXT_KEEP;
  while (cut < window.length && window[cut]?.role !== 'user') cut++;
  // No user message in the tail (one very long tool-heavy turn): keep the window as it is.
  if (cut >= window.length) return { start: from, toSummarise: [] };
  return { start: from + cut, toSummarise: window.slice(0, cut) };
}
