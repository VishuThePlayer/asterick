// The routing page's edits before they are applied: one draft for every job, pure, so the page and the tests share it.
// Dropping a row changes the draft only; nothing reaches the router until Apply.

import type { Job, RouteChanges } from "../api";

export type Routes = Partial<Record<Job, string[]>>;

/** `base` is the revision the edits started from, `latest` the newest one heard of, `server` what the server last said, `steps` the edits. */
export type Draft = { base: number; latest: number; steps: Routes; server: Routes };

export type Action =
  | { type: "move"; job: Job; from: number; to: number }
  /** A new order for the whole route, as a drag ends with. */
  | { type: "order"; job: Job; steps: string[] }
  | { type: "add"; job: Job; step: string; at?: number }
  | { type: "remove"; job: Job; step: string }
  | { type: "discard"; job: Job }
  | { type: "preset"; changes: RouteChanges }
  | { type: "synced"; revision: number; server: Routes }
  /** Keeps the edits and takes the server's latest revision as their base. */
  | { type: "rebase" };

const same = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((step, at) => step === b[at]);

export const routeOf = (draft: Draft, job: Job): string[] => draft.steps[job] ?? draft.server[job] ?? [];

export function start(revision: number, server: Routes): Draft {
  return { base: revision, latest: revision, steps: {}, server };
}

function withRoute(draft: Draft, job: Job, steps: string[]): Draft {
  const next = { ...draft.steps };
  if (same(steps, draft.server[job])) delete next[job];
  else next[job] = steps;
  return { ...draft, steps: next };
}

export function reduce(draft: Draft, action: Action): Draft {
  switch (action.type) {
    case "move": {
      const steps = [...routeOf(draft, action.job)];
      const { from } = action;
      const to = Math.max(0, Math.min(action.to, steps.length - 1));
      if (from < 0 || from >= steps.length || from === to) return draft;
      const [moved] = steps.splice(from, 1);
      if (moved === undefined) return draft;
      steps.splice(to, 0, moved);
      return withRoute(draft, action.job, steps);
    }
    case "order":
      return withRoute(draft, action.job, [...action.steps]);
    case "add": {
      const steps = [...routeOf(draft, action.job)];
      if (steps.includes(action.step)) return draft;
      const at = action.at === undefined ? steps.length : Math.max(0, Math.min(action.at, steps.length));
      steps.splice(at, 0, action.step);
      return withRoute(draft, action.job, steps);
    }
    case "remove": {
      const steps = routeOf(draft, action.job);
      if (!steps.includes(action.step)) return draft;
      return withRoute(draft, action.job, steps.filter((step) => step !== action.step));
    }
    case "discard": {
      const next = { ...draft.steps };
      delete next[action.job];
      return { ...draft, steps: next };
    }
    case "preset": {
      let next = draft;
      for (const [job, steps] of Object.entries(action.changes) as [Job, string[]][]) next = withRoute(next, job, steps);
      return next;
    }
    case "synced": {
      // A job whose edit now matches the server is no longer an edit; any other edit is kept.
      const steps: Routes = {};
      for (const [job, route] of Object.entries(draft.steps) as [Job, string[]][]) {
        if (!same(route, action.server[job])) steps[job] = route;
      }
      const kept = Object.keys(steps).length > 0;
      return { base: kept ? draft.base : action.revision, latest: action.revision, steps, server: action.server };
    }
    case "rebase":
      return { ...draft, base: draft.latest };
  }
}

export function dirty(draft: Draft, job: Job): boolean {
  return draft.steps[job] !== undefined;
}

/** How a route changed: steps that changed place (among those on both), added, removed. */
export function diff(before: readonly string[], after: readonly string[]): { moved: number; added: string[]; removed: string[] } {
  const added = after.filter((step) => !before.includes(step));
  const removed = before.filter((step) => !after.includes(step));
  const kept = before.filter((step) => after.includes(step));
  const order = after.filter((step) => before.includes(step));
  const moved = kept.filter((step, at) => order[at] !== step).length;
  return { moved, added, removed };
}

/** The PUT body: every job with an edit, an emptied route included (the server refuses it, by name). */
export function changes(draft: Draft): RouteChanges {
  return { ...draft.steps };
}

/** True when edits are open and the routes changed elsewhere since they began. */
export function stale(draft: Draft, revision: number): boolean {
  return Object.keys(draft.steps).length > 0 && draft.base !== revision;
}
