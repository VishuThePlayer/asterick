import { Layers } from "lucide-react";

import { FeedRow } from "../ui/FeedRow";
import { Score } from "../ui/Score";
import { isOpenDraft } from "./hooks";
import { hostOf } from "./StoryHeader";
import { bestScore, newestAt, outcomeSummary, type StoryGroup } from "./stories";

type Props = { group: StoryGroup; selected: boolean; onSelect: () => void };

/** Every version of one story as a single row: the best preview. Selecting it opens the drafts in the panel. */
export function StoryGroupRow({ group, selected, onSelect }: Props) {
  const open = group.drafts.filter(isOpenDraft);
  const best = open[0];
  const score = bestScore(open);
  const headline = group.title ?? best?.text.split("\n")[0] ?? hostOf(group.url) ?? "Untitled story";
  const time = new Date(newestAt(group)).toISOString();

  if (!best) return <FeedRow leading={<Layers aria-hidden="true" />} title={headline} meta={outcomeSummary(group.drafts)} time={time} />;

  return (
    <FeedRow
      leading={<Layers aria-hidden="true" />}
      title={headline}
      selected={selected}
      onSelect={onSelect}
      time={time}
      meta={
        <>
          <span>
            {open.length} {open.length === 1 ? "draft" : "drafts"}
          </span>
          {score !== null && (
            <span>
              best <Score value={score} scale="draft" />
            </span>
          )}
          {hostOf(group.url) && <span>{hostOf(group.url)}</span>}
        </>
      }
    >
      <p className="group-preview">{best.text}</p>
    </FeedRow>
  );
}
