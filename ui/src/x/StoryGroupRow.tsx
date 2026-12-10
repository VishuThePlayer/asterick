import { ChevronUp } from "lucide-react";
import { useState } from "react";

import { DraftList } from "./DraftList";
import { isOpenDraft } from "./hooks";
import { StoryHeader } from "./StoryHeader";
import { bestScore, newestAt, outcomeSummary, type StoryGroup } from "./stories";

type Props = { group: StoryGroup; onDiscard: (...drafts: StoryGroup["drafts"]) => void };

/** Every version of one story as a single row: the best preview, and Review to open the rest in place. */
export function StoryGroupRow({ group, onDiscard }: Props) {
  const [reviewing, setReviewing] = useState(false);
  const open = group.drafts.filter(isOpenDraft);
  const best = open[0];
  const score = bestScore(open);

  return (
    <article className="story-group" aria-label={group.title ?? "Drafts"}>
      <StoryHeader title={group.title ?? best?.text.split("\n")[0] ?? null} url={group.url} at={new Date(newestAt(group)).toISOString()} />
      {best ? (
        <>
          <div className="group-line">
            <span className="mono">
              {open.length} {open.length === 1 ? "draft" : "drafts"}
              {score !== null && ` · best ${score.toFixed(1)}`}
            </span>
            <button type="button" className="chip-btn" aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>
              {reviewing ? <ChevronUp aria-hidden="true" /> : null}
              {reviewing ? "Close" : "Review"}
            </button>
          </div>
          {reviewing ? <DraftList drafts={open} onDiscard={onDiscard} /> : <p className="group-preview">{best.text}</p>}
        </>
      ) : (
        <p className="mono">{outcomeSummary(group.drafts)}</p>
      )}
    </article>
  );
}
