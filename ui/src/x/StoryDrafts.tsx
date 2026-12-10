import { DraftList } from "./DraftList";
import { isOpenDraft } from "./hooks";
import { StoryHeader } from "./StoryHeader";
import { newestAt, type StoryGroup } from "./stories";

type Props = { group: StoryGroup; onDiscard: (...drafts: StoryGroup["drafts"]) => void };

/** The context panel body for a story: its source, then every open version to review. */
export function StoryDrafts({ group, onDiscard }: Props) {
  return (
    <div className="story-drafts">
      {group.url && <StoryHeader title={null} url={group.url} at={new Date(newestAt(group)).toISOString()} />}
      <DraftList key={group.key} drafts={group.drafts.filter(isOpenDraft)} autoFocus onDiscard={onDiscard} />
    </div>
  );
}
