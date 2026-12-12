/**
 * click_sequence arguments, checked before anything runs. Pure logic (no browser), so it can be tested.
 * One call clicks a short chain of controls ("More options for…" → "Delete" → "Delete") and, with
 * repeat_until_gone, does it again until nothing matches the first step. The user approves the
 * whole batch once (see tools.ts); the page side is pageClickSequence.
 */
export type SequenceStep = { label: string; match: 'exact' | 'prefix' | 'contains'; role?: string; scope?: string };
export type ClickSequence = { steps: SequenceStep[]; repeatUntilGone: boolean; max: number; waitMs: number };

export const SEQUENCE_MAX_ROUNDS = 50;
export const SEQUENCE_DEFAULT_ROUNDS = 25;
export const SEQUENCE_DEFAULT_WAIT_MS = 3_000;
/** The whole batch must end before the bridge gives up (45 s). */
export const SEQUENCE_BUDGET_MS = 40_000;
const MAX_STEPS = 6;

const DESTRUCTIVE = /\b(delete|remove|discard|clear|unsubscribe)\b/i;

/** The checked sequence, or what is wrong with the arguments. */
export function parseClickSequence(args: Record<string, unknown>): ClickSequence | string {
  if (!Array.isArray(args.steps) || args.steps.length === 0) return 'steps must be a non-empty array of { label, match }.';
  if (args.steps.length > MAX_STEPS) return `At most ${MAX_STEPS} steps.`;
  const steps: SequenceStep[] = [];
  for (const [index, raw] of args.steps.entries()) {
    const step = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const label = typeof step.label === 'string' ? step.label.replace(/\s+/g, ' ').trim() : '';
    if (!label) return `Step ${index + 1} needs a label.`;
    const match = step.match ?? 'exact';
    if (match !== 'exact' && match !== 'prefix' && match !== 'contains') return `Step ${index + 1}: match must be "exact", "prefix" or "contains".`;
    steps.push({
      label, match,
      ...(typeof step.role === 'string' && step.role.trim() ? { role: step.role.trim() } : {}),
      ...(typeof step.scope === 'string' && step.scope.trim() ? { scope: step.scope.trim() } : {}),
    });
  }
  const max = typeof args.max === 'number' && Number.isFinite(args.max) ? Math.min(SEQUENCE_MAX_ROUNDS, Math.max(1, Math.floor(args.max))) : SEQUENCE_DEFAULT_ROUNDS;
  const waitMs = typeof args.wait_ms === 'number' && Number.isFinite(args.wait_ms) ? Math.min(10_000, Math.max(100, Math.floor(args.wait_ms))) : SEQUENCE_DEFAULT_WAIT_MS;
  return { steps, repeatUntilGone: args.repeat_until_gone === true, max, waitMs };
}

/**
 * What the user is asked to approve, once for the whole batch. It depends only on the arguments and
 * the host (not on how many items the page shows now), so an approval given late still fits the retry.
 */
export function sequenceApprovalLabel(sequence: ClickSequence, host: string): string {
  const rounds = sequence.repeatUntilGone ? sequence.max : 1;
  const verb = sequence.steps.some(step => DESTRUCTIVE.test(step.label)) ? 'Delete' : 'Click through';
  const first = sequence.steps[0]!.label.slice(0, 50);
  const chain = sequence.steps.map(step => step.label.slice(0, 30)).join(' → ');
  return `${verb} up to ${rounds} ${rounds === 1 ? 'item' : 'items'} matching '${first}${sequence.steps[0]!.match === 'exact' ? '' : '…'}' (${chain}) on ${host || 'this site'}`;
}
