import { Newspaper } from "lucide-react";

import { api, type Story } from "../api";
import { useOpenTask } from "../shell/tasks";
import { Button } from "../ui/Button";
import { FeedRow } from "../ui/FeedRow";
import { isXStatus } from "./DraftExtras";
import { useEngineRun } from "./hooks";

/** One line per story: headline, how widely it is covered, and a way to draft it. */
export function NewsRow({ story, time }: { story: Story; time: string }) {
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
