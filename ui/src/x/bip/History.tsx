import { useState } from "react";

import type { BipDraft, BipPosting, BipStory, DraftAuto } from "../../api";
import { ago, count } from "../../format";
import { Chip } from "../../ui/Chip";
import { SegmentedControl } from "../../ui/SegmentedControl";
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
      {file && <Thumb path={file} why={story.media.find((one) => one.path === file)?.why ?? "The picture it carried"} />}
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
    </li>
  );
}

/** A past story in one line; opening it shows the whole card. */
function StoryRow({ story, auto, posting }: { story: BipStory; auto: Record<string, DraftAuto>; posting: BipPosting }) {
  const now = useNow(60_000);
  const [open, setOpen] = useState(false);
  const draft = liveDraft(story);
  const stand = standing(story, draft, draft ? auto[String(draft.id)] : undefined, posting, now);
  return (
    <li className="bip-past">
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="bip-past-head">
          <span className="bip-past-title truncate">{story.skipped ? `${KIND[story.kind] ?? story.kind}: nothing to post` : story.title}</span>
          <Chip tone={stand.tone}>{stand.label}</Chip>
          <span className="mono">
            {[story.project, story.versions.length > 0 ? `${story.versions.length} versions` : null, ago(story.created_at, now)].filter(Boolean).join(" · ")}
          </span>
        </summary>
        {open && <StoryCard story={story} auto={draft ? auto[String(draft.id)] : undefined} posting={posting} />}
      </details>
    </li>
  );
}

/** What went out, with its views, and the stories of earlier days. */
export function History({ stories, auto, posting }: { stories: BipStory[]; auto: Record<string, DraftAuto>; posting: BipPosting }) {
  const [view, setView] = useState<View>("posted");
  const posted = stories
    .flatMap((story) => story.drafts.filter(isPosted).map((draft) => ({ story, draft })))
    .sort((a, b) => (b.draft.posted_at ?? "").localeCompare(a.draft.posted_at ?? ""));
  const views = posted.reduce((sum, { draft }) => sum + (draft.views ?? 0), 0);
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
          <ul className="bip-past-list">
            {stories.map((story) => (
              <StoryRow key={story.key} story={story} auto={auto} posting={posting} />
            ))}
          </ul>
        ))}
    </section>
  );
}
