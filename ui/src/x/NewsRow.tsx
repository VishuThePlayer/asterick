import { LoaderCircle } from "lucide-react";
import { useState } from "react";

import { api, type Story } from "../api";
import { relativeTime } from "../format";
import { useEngineRun } from "./hooks";

/** More than this many stories in a row fold into one line. */
const SHOWN_IN_A_ROW = 3;

/** One muted line per story: headline, how widely it is covered, and a way to draft it. */
function NewsRow({ story, time }: { story: Story; time: string }) {
  const draft = useEngineRun(() => api.draftStory(story.id));
  const note = draft.data?.skipped ?? story.engine_note;
  return (
    <div className="news-row">
      <a className="news-title" href={story.url} target="_blank" rel="noreferrer" title={story.title}>{story.title}</a>
      <span className="mono news-meta">
        {story.coverage} {story.coverage === 1 ? "source" : "sources"}
        {story.top_points !== null && ` · ${story.top_points} pts`}
      </span>
      <button type="button" className="chip-btn" disabled={draft.isPending} onClick={() => draft.mutate()}>
        {draft.isPending ? <LoaderCircle className="spin" aria-hidden="true" /> : null}
        {draft.isPending ? "Drafting…" : "Draft this"}
      </button>
      <time className="mono" dateTime={time}>{relativeTime(time)}</time>
      {note && <span className="feed-note">{note}</span>}
      {draft.error && <span className="error">{draft.error.message}</span>}
    </div>
  );
}

type Item = { story: Story; time: string };

/** A run of news items; a long run shows its newest story and folds the rest behind a count. */
export function NewsRun({ items }: { items: Item[] }) {
  const [open, setOpen] = useState(false);
  const folded = items.length > SHOWN_IN_A_ROW && !open;
  const shown = folded ? items.slice(-1) : items;
  return (
    <div className="news-run">
      {items.length > SHOWN_IN_A_ROW && (
        <button type="button" className="fold-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Fold stories" : `${items.length} new stories`}
        </button>
      )}
      {shown.map((item) => (
        <NewsRow key={item.story.id} {...item} />
      ))}
    </div>
  );
}
