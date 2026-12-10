import { apiJson } from './api';

/** What the Asterick engine reports about the runs it started and the questions they ask. */
export type Interaction = { runId: string; runTitle: string; id: string; kind: 'approval' | 'question' | 'secret' | 'human'; prompt: string; secretKind?: string; createdAt: string };
export type RunSummary = { id: string; kind: string; title: string; status: string; result: string };

/** Runs that are still going; they count as active however long ago their last call was. */
export const ACTIVE_RUN_STATUSES = ['queued', 'running', 'waiting', 'awaiting_approval'];

export const fetchInteractions = async () => (await apiJson<{ pending: Interaction[] }>('/v1/interactions')).pending;
export const fetchRuns = async () => (await apiJson<{ runs: RunSummary[] }>('/v1/runs')).runs;
