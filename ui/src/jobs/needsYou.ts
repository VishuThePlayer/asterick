import { useSyncExternalStore } from "react";

import { pendingOf, useRuns, type Pending } from "./hooks";
import type { Run } from "./api";

const KEY = "asterick.jobs.acknowledged";
const CHANGED = "asterick:acknowledged";
const FAILED_WINDOW_MS = 86_400_000;

const read = (): string => localStorage.getItem(KEY) ?? "[]";

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
}

/** Ids of failed runs the user has dismissed; kept on this computer only. */
function useAcknowledged(): string[] {
  const raw = useSyncExternalStore(subscribe, read);
  return JSON.parse(raw) as string[];
}

export function acknowledge(runId: string) {
  const ids = JSON.parse(read()) as string[];
  localStorage.setItem(KEY, JSON.stringify([...ids, runId].slice(-200)));
  window.dispatchEvent(new Event(CHANGED));
}

/** One thing blocked on the user: a prompt from a run, or a recent failure to look at. */
export type NeedsYouItem = { kind: "prompt"; at: string; item: Pending } | { kind: "failed"; at: string; run: Run };

/** Prompts and recent failed runs, newest first. */
export function useNeedsYou(): NeedsYouItem[] {
  const runs = useRuns().data ?? [];
  const acknowledged = useAcknowledged();
  const prompts = pendingOf(runs).map((item): NeedsYouItem => ({ kind: "prompt", at: item.interaction.createdAt, item }));
  const failed = runs
    .filter((run) => run.status === "failed" && !acknowledged.includes(run.id) && Date.now() - new Date(run.createdAt).getTime() < FAILED_WINDOW_MS)
    .map((run): NeedsYouItem => ({ kind: "failed", at: run.createdAt, run }));
  return [...prompts, ...failed].sort((a, b) => b.at.localeCompare(a.at));
}
