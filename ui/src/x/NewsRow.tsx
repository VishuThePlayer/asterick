import { Newspaper } from "lucide-react";
import { useState } from "react";

import { api, type Story } from "../api";
import { useOpenTask } from "../shell/tasks";
import { Button } from "../ui/Button";
import { FeedRow } from "../ui/FeedRow";
import { isXStatus } from "./DraftExtras";
import { useEngineRun } from "./hooks";

/** More than this many stories in a row fold into one line. */
const SHOWN_IN_A_ROW = 3;

/** One line per story: headline, how widely it is covered, and a way to draft it. */
function NewsRow({ story, time }: { story: Story; time: string }) {
  // A post on X is drafted as a quote of it; the user picks Quote when sending.
  const quotable = isXStatus(story.url);
  const draft = useEngineRun(() => (quotable ? api.draftQuote(story.id) : api.draftStory(story.id)));
  const running = useOpenTask(`story:${story.id}`, ["engine.story", "engine.quote"]);
  const note = story.engine_note;
  return (
    <FeedRow
      leading={<Newspaper aria-hidden="true" />}
      title={
        <a className="link" href={story.url} target="_blank" rel="noreferrer" title={story.title}>
          {story.title}
        </a>
      }
      meta={
        <span>
          {story.coverage} {story.coverage === 1 ? "source" : "sources"}
          {story.top_points !== null && ` · ${story.top_points} pts`}
        </span>
      }
      time={time}
      actions={
        <Button size="sm" loading={draft.isPending || running !== undefined} onClick={() => draft.mutate()}>
          {quotable ? "Draft a quote" : "Draft this"}
        </Button>
      }
    >
      {note && <p className="quiet">{note}</p>}
    </FeedRow>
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
        <Button size="sm" variant="ghost" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Fold stories" : `${items.length} new stories`}
        </Button>
      )}
      {shown.map((item) => (
        <NewsRow key={item.story.id} {...item} />
      ))}
    </div>
  );
}
