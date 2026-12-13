import { useState } from "react";

import type { BipDraft, BipPosting, BipStory, DraftAuto } from "../../api";
import { ago, count } from "../../format";
import { Timeline, type TimelineEvent, type TimelineTally } from "../../kit/arc/Timeline";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { StatusDot, type Status } from "../../ui/Status";
import { useNow } from "../hooks";
import { StoryCard, Thumb } from "./StoryCard";
import { isPosted, KIND, liveDraft, standing } from "./when";

type View = "posted" | "stories";

function postUrl(draft: BipDraft): string | null {
  return draft.post_id ? `https://x.com/i/status/${draft.post_id}` : null;
}

/** One post that went out: its picture, its words, its views. */
function PostedRow({ story, draft }: { story: BipStory; draft: BipDraft }) {
  const url = postUrl(draft);
  const file = draft.media_kind === "file" && draft.media_query ? draft.media_query : null;
  return (
    <li className="bip-posted">
      <div className="bip-posted-main">
        <p className="bip-posted-text">{draft.text}</p>
        <span className="mono">
          {[story.project ?? KIND[story.kind] ?? story.kind, draft.posted_at ? ago(draft.posted_at) : "posted"].join(" · ")}
          {url && (
            <>
              {" · "}
              <a className="link" href={url} target="_blank" rel="noreferrer">
                open on X
              </a>
            </>
          )}
        </span>
      </div>
      <span className="bip-views" title="Views, as last read from X">
        <strong>{count(draft.views)}</strong>
        <span className="mono">views</span>
      </span>
      {file && <Thumb path={file} why={story.media.find((one) => one.path === file)?.why ?? "The picture it carried"} />}
    </li>
  );
}

type Mark = "posted" | "waits" | "nothing";
const MARK: Record<Mark, { status: Status; title: string }> = {
  posted: { status: "done", title: "Posted" },
  waits: { status: "stopped", title: "Waits: it can still go out" },
  nothing: { status: "queued", title: "Nothing was posted" },
};

/** A past story as a row of the day it was made: the mark, the title, its standing when that is not "posted", the views. Opening it shows the whole card. */
function storyEvent(story: BipStory, auto: Record<string, DraftAuto>, posting: BipPosting, now: number): TimelineEvent & { mark: Mark } {
  const draft = liveDraft(story);
  const stand = standing(story, draft, draft ? auto[String(draft.id)] : undefined, posting, now);
  const posted = story.drafts.find(isPosted);
  const mark: Mark = posted ? "posted" : stand.open || stand.label === "Scheduled" ? "waits" : "nothing";
  const title = story.skipped ? `${KIND[story.kind] ?? story.kind}: nothing to post` : story.title;
  return {
    id: story.key,
    at: story.created_at,
    mark,
    tone: stand.attention ? "attention" : "neutral",
    marker: (
      <span className="log-mark" title={MARK[mark].title}>
        <StatusDot status={MARK[mark].status} />
      </span>
    ),
    content: (
      <span className="hist-line">
        <span className="hist-title truncate">
          {mark === "posted" ? <span className="sr-only">Posted: </span> : (
            <span className="log-state" data-tone={stand.attention ? "attention" : undefined} title={stand.line}>
              {stand.label}
            </span>
          )}
          {title}
        </span>
        {story.project && <span className="hist-project truncate">{story.project}</span>}
        <span className="hist-views" title="Views, as last read from X">
          {posted && posted.views !== null ? `${count(posted.views)} views` : ""}
        </span>
      </span>
    ),
    detail: () => <StoryCard story={story} auto={draft ? auto[String(draft.id)] : undefined} posting={posting} />,
  };
}

const TALLY: [Mark, string][] = [["posted", "posted"], ["waits", "waiting"], ["nothing", "nothing posted"]];

/** What went out, with its views, and the stories of earlier days. */
export function History({ stories, auto, posting }: { stories: BipStory[]; auto: Record<string, DraftAuto>; posting: BipPosting }) {
  const [view, setView] = useState<View>("posted");
  const posted = stories
    .flatMap((story) => story.drafts.filter(isPosted).map((draft) => ({ story, draft })))
    .sort((a, b) => (b.draft.posted_at ?? "").localeCompare(a.draft.posted_at ?? ""));
  const views = posted.reduce((sum, { draft }) => sum + (draft.views ?? 0), 0);
  const now = useNow(60_000);
  const events = stories.map((story) => storyEvent(story, auto, posting, now));
  const marks = new Map(events.map((event) => [event.id, event]));
  /** What a day came to, from every story of that day. */
  const tally = (ids: string[]): TimelineTally[] => {
    const first = ids[0] ? marks.get(ids[0]) : undefined;
    const day = first?.at ? new Date(first.at).toDateString() : "";
    const ofDay = events.filter((event) => event.at && new Date(event.at).toDateString() === day);
    return TALLY.map(([mark, label]) => ({ key: mark, value: ofDay.filter((event) => event.mark === mark).length, label }));
  };
  return (
    <section className="x-sub" aria-labelledby="bip-history">
      <div className="section-head">
        <h3 id="bip-history" className="x-sub-title">
          Project posts and earlier stories
        </h3>
        <SegmentedControl
          label="History view"
          value={view}
          onChange={setView}
          options={[
            { value: "posted", label: "Posts", count: posted.length },
            { value: "stories", label: "Earlier stories", count: stories.length },
          ]}
        />
      </div>
      {view === "posted" &&
        (posted.length === 0 ? (
          <p className="quiet">No project post has gone out yet. The first one that clears the editor shows here with its views.</p>
        ) : (
          <>
            <p className="mono">
              {posted.length} {posted.length === 1 ? "post" : "posts"} in the last 30 days · {count(views)} views
            </p>
            <ul className="bip-posted-list">
              {posted.map(({ story, draft }) => (
                <PostedRow key={draft.id} story={story} draft={draft} />
              ))}
            </ul>
          </>
        ))}
      {view === "stories" &&
        (stories.length === 0 ? (
          <p className="quiet">No earlier stories in the last 30 days.</p>
        ) : (
          <Timeline className="log hist" label="Earlier stories" now={now} tally={tally} events={events} />
        ))}
    </section>
  );
}
