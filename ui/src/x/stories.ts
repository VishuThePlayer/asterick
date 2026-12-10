import type { Draft } from "../api";
import { isOpenDraft } from "./hooks";

/** Open drafts older than this have probably gone cold. */
export const STALE_AFTER_MS = 48 * 3_600_000;

/** All the versions written for one story, best first. */
export type StoryGroup = {
  key: string;
  title: string | null;
  url: string | null;
  drafts: Draft[];
};

const byScore = (a: Draft, b: Draft) => (b.score ?? -1) - (a.score ?? -1) || b.id - a.id;

/** Groups by story link, then story title; a draft with no story stands alone. */
export function groupByStory(drafts: Draft[]): StoryGroup[] {
  const groups = new Map<string, StoryGroup>();
  for (const draft of drafts) {
    const key = draft.story_url || draft.story_title || `draft-${draft.id}`;
    const group = groups.get(key) ?? { key, title: draft.story_title ?? null, url: draft.story_url ?? null, drafts: [] };
    group.drafts.push(draft);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({ ...group, drafts: group.drafts.sort(byScore) }));
}

export const newestAt = (group: StoryGroup) => Math.max(...group.drafts.map((draft) => Date.parse(draft.created_at)));

export const isStale = (draft: Draft) => draft.status === "proposed" && Date.now() - Date.parse(draft.created_at) > STALE_AFTER_MS;

export const openDrafts = (group: StoryGroup) => group.drafts.filter(isOpenDraft);

export const bestScore = (drafts: Draft[]) => drafts.find((draft) => draft.score != null)?.score ?? null;

/** "Posted 1, discarded 2" for a story nobody needs to look at again. */
export function outcomeSummary(drafts: Draft[]): string {
  const posted = drafts.filter((draft) => draft.status === "posted").length;
  const discarded = drafts.filter((draft) => draft.status === "rejected").length;
  const parts = [posted > 0 && `posted ${posted}`, discarded > 0 && `discarded ${discarded}`].filter(Boolean).join(" \u00b7 ");
  return parts.charAt(0).toUpperCase() + parts.slice(1);
}
