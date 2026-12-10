import { useNeedsYou } from "../jobs/needsYou";

/** How many things across the workspaces are blocked on the user: approvals, questions, handoffs, failed runs. X drafts are not counted. */
export function useNeedsYouCount(): number {
  return useNeedsYou().length;
}
