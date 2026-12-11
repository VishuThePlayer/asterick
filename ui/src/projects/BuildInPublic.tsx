import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, type Episode, type EpisodeState } from "../api";
import { Button } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { SkeletonList } from "../ui/Skeleton";

const STATE: Record<EpisodeState, { label: string; tone: ChipTone }> = {
  waiting: { label: "Waiting", tone: "muted" },
  drafted: { label: "In your Queue", tone: "accent-soft" },
  posted: { label: "Posted", tone: "outline" },
  stuck: { label: "No draft after 3 tries", tone: "attention" },
};

/** The build-in-public series, from the first idea to today. Drafts land in the Queue; you approve and post. */
export function BuildInPublic() {
  const queryClient = useQueryClient();
  const backlog = useQuery({ queryKey: ["backlog"], queryFn: api.backlog });
  const posted = useMutation({
    mutationFn: api.markEpisodePosted,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["backlog"] }),
  });
  const data = backlog.data;
  const left = data?.episodes.filter((episode) => episode.state === "waiting").length ?? 0;

  return (
    <section className="backlog">
      <h2 className="section-title">Build in public</h2>
      {backlog.isLoading && <SkeletonList rows={2} height={40} />}
      {backlog.error && <p className="error">{backlog.error.message}</p>}
      {data && !data.on && <p className="quiet">Switched off: per_day is 0 in [build_in_public] of asterick.toml.</p>}
      {data?.on && (
        <>
          <p className="quiet">
            Up to {data.per_day} episodes a day, at least {Math.round((data.gap_minutes ?? 0) / 60)} h apart, in order. Each draft may use only its episode's facts.{" "}
            {data.next === null ? "The series has caught up with today." : `${left} to go; next is episode ${data.next}.`} Started today: {data.started_today}.
          </p>
          <ul className="episode-list">
            {data.episodes.map((episode) => (
              <EpisodeRow key={episode.seq} episode={episode} next={episode.seq === data.next} onPosted={() => posted.mutate(episode.seq)} />
            ))}
          </ul>
          {posted.error && <p className="error">{posted.error.message}</p>}
        </>
      )}
    </section>
  );
}

function EpisodeRow({ episode, next, onPosted }: { episode: Episode; next: boolean; onPosted: () => void }) {
  const state = STATE[episode.state];
  return (
    <li className="episode" data-next={next || undefined}>
      <div className="episode-main">
        <span className="episode-title">
          <span className="mono">{episode.seq}</span> {episode.title}
        </span>
        <span className="episode-chips">
          <Chip tone={state.tone}>{state.label}</Chip>
          {next && <Chip tone="info">Next</Chip>}
        </span>
      </div>
      {(episode.state === "waiting" || episode.state === "stuck" || episode.state === "drafted") && (
        <Button size="sm" variant="ghost" className="episode-mark" onClick={onPosted} title="Skip it: you already posted this one">
          Mark as posted
        </Button>
      )}
    </li>
  );
}
