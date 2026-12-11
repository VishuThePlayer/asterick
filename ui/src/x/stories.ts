import type { Draft } from "../api";

/** A draft that still waits for the user's decision or for Post: not sent to X yet, not posted. */
export const isOpenDraft = (draft: Draft) => draft.stage === "proposed" || draft.stage === "approved";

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

export const bestScore = (drafts: Draft[]) => drafts.find((draft) => draft.score != null)?.score ?? null;

/** A draft sent to X, with the other versions of its story that wait behind it. */
export type OnX = { draft: Draft; others: Draft[] };

export type Queue = {
  /** Stories that need a decision, in the order to review them. */
  stories: StoryGroup[];
  /** Posts in flight, those that need the user first, then the ones just confirmed. */
  onX: OnX[];
  /** Posts Asterick could not settle by itself. */
  needsUser: number;
};

const needsUser = (draft: Draft) => draft.stage === "unseen" || (draft.stage === "posting" && draft.publish?.candidate != null);

/**
 * Splits drafts into what to review and what is on X. A story with a version on X leaves the review
 * flow whole: the user is done with it unless Asterick says otherwise. Review order: a story with an
 * approved version first, then the best score, then the newest.
 */
export function buildQueue(drafts: Draft[]): Queue {
  const groups = groupByStory(drafts.filter((draft) => draft.stage !== "posted" && draft.stage !== "rejected"));
  const inFlight = (draft: Draft) => draft.stage === "posting" || draft.stage === "unseen";
  const stories = groups.filter((group) => !group.drafts.some(inFlight));
  const sent = groups.flatMap((group) =>
    group.drafts.filter(inFlight).map((draft) => ({ draft, others: group.drafts.filter((other) => other.id !== draft.id && !inFlight(other)) })),
  );
  const posted = drafts.filter((draft) => draft.stage === "posted").map((draft) => ({ draft, others: [] }));
  const hasApproved = (group: StoryGroup) => group.drafts.some((draft) => draft.stage === "approved");
  stories.sort(
    (a, b) =>
      Number(hasApproved(b)) - Number(hasApproved(a)) || (bestScore(b.drafts) ?? -1) - (bestScore(a.drafts) ?? -1) || newestAt(b) - newestAt(a),
  );
  sent.sort((a, b) => Number(needsUser(b.draft)) - Number(needsUser(a.draft)) || a.draft.id - b.draft.id);
  return { stories, onX: [...sent, ...posted], needsUser: sent.filter((row) => needsUser(row.draft)).length };
}

/** "Posted 1, discarded 2" for a story nobody needs to look at again. */
export function outcomeSummary(drafts: Draft[]): string {
  const posted = drafts.filter((draft) => draft.status === "posted").length;
  const discarded = drafts.filter((draft) => draft.status === "rejected").length;
  const parts = [posted > 0 && `posted ${posted}`, discarded > 0 && `discarded ${discarded}`].filter(Boolean).join(" · ");
  return parts.charAt(0).toUpperCase() + parts.slice(1);
}
