import { useEffect, useState } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { isTyping } from "../shell/useShortcuts";
import { EmptyState } from "../ui/EmptyState";
import { SkeletonList } from "../ui/Skeleton";
import { DraftNextButton } from "./DraftNextButton";
import { DraftList } from "./DraftList";
import { isOpenDraft, useDrafts } from "./hooks";
import { StaleDrafts } from "./StaleDrafts";
import { StoryHeader } from "./StoryHeader";
import { groupByStory, isStale, newestAt } from "./stories";
import { useDraftTriage } from "./useDraftTriage";

/** Proposed and approved drafts, one story at a time: its versions, best first, ready for the keyboard. */
export function XQueue() {
  const drafts = useDrafts();
  const triage = useDraftTriage();
  const [position, setPosition] = useState(0);

  const open = (drafts.data ?? []).filter((draft) => isOpenDraft(draft) && !triage.isHeld(draft));
  const stories = groupByStory(open.filter((draft) => !isStale(draft))).sort((a, b) => newestAt(b) - newestAt(a));
  const index = Math.min(position, Math.max(stories.length - 1, 0));
  const story = stories[index];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "n" || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      setPosition((current) => (current + 1) % Math.max(stories.length, 1));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stories.length]);

  return (
    <ScrollPage>
      {drafts.error && <p className="error">{drafts.error.message}</p>}
      {drafts.isLoading && <SkeletonList />}
      {story && (
        <section aria-label="Story">
          <StoryHeader title={story.title} url={story.url} at={new Date(newestAt(story)).toISOString()} lead={`Story ${index + 1} of ${stories.length}`} />
          <DraftList key={story.key} drafts={story.drafts} dimRest autoFocus onDiscard={triage.discard} />
          <p className="queue-hint">
            <kbd>↑</kbd><kbd>↓</kbd> versions · <kbd>→</kbd> approve · <kbd>←</kbd> discard · <kbd>⇧←</kbd> discard all · <kbd>E</kbd> edit · <kbd>N</kbd> next story · <kbd>?</kbd> all shortcuts
          </p>
        </section>
      )}
      {drafts.data && !story && <EmptyState title="No drafts waiting." action={<DraftNextButton variant="secondary" />} />}
      <StaleDrafts drafts={open.filter(isStale)} onDiscardAll={(stale) => triage.rejectNow(stale, "stale")} />
    </ScrollPage>
  );
}
