import { browser } from 'wxt/browser';
import { rememberTab, USER_CHOSEN_PURPOSE } from './agent-tabs';
import { apiJson } from './api';
import type { RunSummary } from './engine';
import { serial } from './serial';

export type RunMode = 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS';
export type RunLabel = { label: string; kind: 'apply' | 'task'; at: number };

export const APPLY_GOAL = 'Apply to the job on this page using my profile. Fill every field, upload my resume, and stop for my approval before submitting.';

export const RUN_LABELS_KEY = 'commaRunLabels';
export const RUN_MODE_KEY = 'commaRunMode';
const KEEP_LABELS = 20;
const LABEL_CHARS = 60;

const exclusive = serial();

export const noWww = (host: string) => host.replace(/^www\./, '');

export async function readRunLabels(): Promise<Record<string, RunLabel>> {
  return ((await browser.storage.local.get(RUN_LABELS_KEY))[RUN_LABELS_KEY] ?? {}) as Record<string, RunLabel>;
}

export async function readRunMode(): Promise<RunMode> {
  return ((await browser.storage.local.get(RUN_MODE_KEY))[RUN_MODE_KEY] ?? 'SUPERVISED') as RunMode;
}

export const saveRunMode = (mode: RunMode) => browser.storage.local.set({ [RUN_MODE_KEY]: mode });

/** The engine titles a run with the first 80 characters of its goal, which makes a poor row name; the panel names it itself. */
const saveLabel = (id: string, label: RunLabel) => exclusive(async () => {
  const labels = await readRunLabels();
  labels[id] = label;
  const newest = Object.entries(labels).sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP_LABELS);
  await browser.storage.local.set({ [RUN_LABELS_KEY]: Object.fromEntries(newest) });
});

/** Start an engine run on this tab. Marking the tab first is what makes the run adopt it instead of opening a blank one. */
export async function startRunHere(tab: { id: number; url: string }, goal: string, kind: RunLabel['kind'], mode: RunMode): Promise<RunSummary> {
  await rememberTab(tab.id, USER_CHOSEN_PURPOSE);
  const { run } = await apiJson<{ run: RunSummary }>('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal, mode }) });
  const label = kind === 'apply' ? `Apply on ${noWww(new URL(tab.url).hostname)}` : goal.slice(0, LABEL_CHARS);
  await saveLabel(run.id, { label, kind, at: Date.now() });
  return run;
}
