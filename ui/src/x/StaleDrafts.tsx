import type { Draft } from "../api";
import { Button } from "../ui/Button";
import { StoryHeader } from "./StoryHeader";
import { groupByStory, newestAt } from "./stories";

type Props = { drafts: Draft[]; onDiscardAll: (drafts: Draft[]) => void };

/** Proposed drafts nobody touched for two days, folded away with one way to clear them. */
export function StaleDrafts({ drafts, onDiscardAll }: Props) {
  if (drafts.length === 0) return null;
  const discardAll = () => {
    if (window.confirm(`Discard ${drafts.length} stale ${drafts.length === 1 ? "draft" : "drafts"}?`)) onDiscardAll(drafts);
  };
  return (
    <details className="stale">
      <summary>Stale ({drafts.length})</summary>
      <div className="stale-body">
        {groupByStory(drafts).map((group) => (
          <StoryHeader key={group.key} title={group.title ?? group.drafts[0]?.text.split("\n")[0] ?? null} url={group.url} at={new Date(newestAt(group)).toISOString()} lead={`${group.drafts.length}×`} />
        ))}
        <Button size="sm" variant="danger" onClick={discardAll}>Discard all</Button>
      </div>
    </details>
  );
}
