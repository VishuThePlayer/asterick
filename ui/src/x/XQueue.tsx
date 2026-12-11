import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { isTyping } from "../shell/useShortcuts";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { SkeletonList } from "../ui/Skeleton";
import { DraftNextButton } from "./DraftNextButton";
import { DraftList } from "./DraftList";
import { CopyLinkButton } from "./DraftExtras";
import { useDrafts, useServiceStatus } from "./hooks";
import { NewsRow } from "./NewsRow";
import { OnXStrip } from "./OnX";
import { StoryHeader } from "./StoryHeader";
import { buildQueue, newestAt } from "./stories";
import { UpNext } from "./UpNext";
import { useDraftTriage } from "./useDraftTriage";

const UP_NEXT = 5;

/** Stories to decide, one at a time: its versions, best first, ready for the keyboard. Posts on X sit above, news to draft from below. */
export function XQueue() {
  const drafts = useDrafts();
  const news = useQuery({ queryKey: ["x-feed"], queryFn: api.newsFeed });
  const triage = useDraftTriage();
  const service = useServiceStatus();
  const [position, setPosition] = useState(0);

  const queue = drafts.data ? buildQueue(drafts.data.filter((draft) => !triage.isHeld(draft))) : null;
  const stories = queue?.stories ?? [];
  // One past the last story is the end of the queue, not a wrap to the first.
  const index = Math.min(position, stories.length);
  const story = stories[index];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "n" && !event.shiftKey) setPosition((current) => Math.min(current + 1, stories.length));
      else if (key === "p" || (key === "n" && event.shiftKey)) setPosition((current) => Math.max(Math.min(current, stories.length) - 1, 0));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stories.length]);

  const checking = queue?.onX.filter((row) => row.draft.stage === "posting").length ?? 0;
  const state = [
    checking > 0 && `${checking} ${checking === 1 ? "post" : "posts"} being checked on X`,
    service.data?.model === false && "The model is offline",
  ].filter(Boolean);

  return (
    <ScrollPage>
      {drafts.error && <p className="error">{drafts.error.message}</p>}
      {drafts.isLoading && <SkeletonList />}
      {queue && <OnXStrip rows={queue.onX} />}
      {story && (
        <section aria-label="Story">
          <StoryHeader
            title={story.title}
            url={story.url}
            at={new Date(newestAt(story)).toISOString()}
            lead={`Story ${index + 1} of ${stories.length}`}
            action={story.url ? <CopyLinkButton url={story.url} /> : undefined}
          />
          <DraftList key={story.key} drafts={story.drafts} dimRest autoFocus storyAbove hints onDiscard={triage.discard} />
        </section>
      )}
      {queue && !story && stories.length > 0 && (
        <EmptyState
          title="That was the last story."
          action={
            <span className="end-actions">
              <Button variant="secondary" onClick={() => setPosition(0)}>Back to the first story</Button>
              <Button variant="ghost" onClick={() => setPosition(stories.length - 1)}>Previous story (P)</Button>
            </span>
          }
        />
      )}
      {queue && stories.length === 0 && <EmptyState title="Nothing to decide.">{state.join(" · ") || "Waiting for the next story."}</EmptyState>}
      <UpNext stories={stories.slice(index + 1, index + 1 + UP_NEXT)} onPick={(offset) => setPosition(index + offset)} />
      <section className="stories" aria-label="Stories">
        <div className="section-head">
          {news.data && news.data.length > 0 ? (
            <details className="stories-fold" open={queue !== null && stories.length === 0}>
              <summary className="mono">{news.data.length} stories to draft from</summary>
              <div className="news-run">
                {news.data.map((item) => item.story && <NewsRow key={item.id} story={item.story} time={item.created_at} />)}
              </div>
            </details>
          ) : (
            <span />
          )}
          <DraftNextButton variant="secondary" size="sm" />
        </div>
      </section>
    </ScrollPage>
  );
}
