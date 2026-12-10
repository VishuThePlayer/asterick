/**
 * How many things across the workspaces are blocked on the user: approvals, questions, handoffs, failed runs.
 * X drafts are not counted. Nothing reports these yet, so it is zero until the Job Manager exists.
 */
export function useNeedsYouCount(): number {
  return 0;
}
