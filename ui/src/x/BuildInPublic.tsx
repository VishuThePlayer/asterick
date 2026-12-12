import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, RefreshCw, TriangleAlert } from "lucide-react";
import { Link } from "react-router";

import { api, mediaUrl, type BipCandidate, type BipPosting, type BuildInPublicData } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { useTasksRunning } from "../shell/tasks";
import { Button } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { EmptyState } from "../ui/EmptyState";
import { SkeletonList } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { History } from "./bip/History";
import { Projects } from "./bip/Projects";
import { StoryCard } from "./bip/StoryCard";
import { isPosted, isToday, liveDraft, slotTime } from "./bip/when";
import "./bip.css";

/** How often the tab reloads: often while Claude is writing, once a minute otherwise. */
const WRITING_POLL_MS = 5_000;
const IDLE_POLL_MS = 60_000;

/** Today's story with its versions and post time, then the projects, then what went out. */
export function BuildInPublic() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const writing = useTasksRunning(["engine.made", "engine.version", "engine.retry", "draft.press"]);
  const data = useQuery({ queryKey: ["build-in-public"], queryFn: api.buildInPublic, refetchInterval: writing ? WRITING_POLL_MS : IDLE_POLL_MS });
  const sync = useMutation({
    mutationFn: api.syncGithub,
    onSuccess: async (done) => {
      toast.show({ message: `GitHub: ${done.repos} repos, ${done.added} new, ${done.commits} new commits.`, duration: 5000 });
      await queryClient.invalidateQueries({ queryKey: ["build-in-public"] });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (error: Error) => toast.show({ message: error.message, tone: "error" }),
  });
  const view = data.data;

  return (
    <ScrollPage wide>
      <div className="section-head">
        <h2 className="section-title">Build in public</h2>
        <Button size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
          Sync GitHub now
        </Button>
      </div>
      {view && <PostingBar posting={view.posting} />}
      {data.isLoading && <SkeletonList rows={4} height={72} />}
      {data.error && !view && (
        <EmptyState icon={TriangleAlert} title="This tab could not load" action={<Button onClick={() => void data.refetch()}>Try again</Button>}>
          {data.error.message}
        </EmptyState>
      )}
      {data.error && view && (
        <p className="error" role="alert">
          Could not refresh: {data.error.message}. Showing what was loaded before.
        </p>
      )}
      {view && (
        <>
          <Today view={view} writing={writing} />
          <Projects projects={view.projects} />
          <History stories={pastStories(view)} auto={view.auto} posting={view.posting} />
        </>
      )}
    </ScrollPage>
  );
}

/** A story belongs to Today while it is from today or its post has not gone out and can still be changed. */
function isCurrent(story: BuildInPublicData["stories"][number], view: BuildInPublicData): boolean {
  if (isToday(story.created_at)) return true;
  const draft = liveDraft(story);
  return draft !== null && !isPosted(draft) && view.auto[String(draft.id)] !== undefined;
}

const hasWork = (story: BuildInPublicData["stories"][number]) => story.drafts.length > 0 || story.versions.length > 0 || story.verdicts.length > 0 || story.skipped !== null || story.engine_note !== null;

function pastStories(view: BuildInPublicData) {
  return view.stories.filter((story) => hasWork(story) && !isCurrent(story, view));
}

/** One row of chips: whether posts go out by themselves, the next slot, the daily cap, the rest. */
function PostingBar({ posting }: { posting: BipPosting }) {
  return (
    <div className="ap-bar" role="group" aria-label="When project posts go out">
      {posting.running ? (
        <Link to="/x/automation" className="ap-chip">
          Autopilot posts <strong>on</strong>
        </Link>
      ) : (
        <Link to="/x/automation" className="ap-chip" data-tone="attention">
          <TriangleAlert aria-hidden="true" />
          Autopilot posts {posting.why ?? "off"}: nothing goes out by itself
        </Link>
      )}
      <span className="ap-chip">
        <CalendarClock aria-hidden="true" />
        Next slot <strong>{posting.next_slot ? slotTime(posting.next_slot) : "none in 36 h"}</strong>
      </span>
      <span className="ap-chip">
        <strong>{posting.per_day}</strong> a day at most
      </span>
      <span className="ap-chip">
        A draft rests <strong>{posting.hold_minutes} min</strong> before it can post
      </span>
    </div>
  );
}

function Today({ view, writing }: { view: BuildInPublicData; writing: boolean }) {
  const current = view.stories.filter((story) => hasWork(story) && isCurrent(story, view));
  const working = view.candidates.filter((candidate) => candidate.verdict !== "nothing").length;
  return (
    <section className="bip-section bip-today" aria-labelledby="bip-today">
      <div className="section-head">
        <h3 id="bip-today" className="section-title">
          Today
        </h3>
        {writing && (
          <span className="bip-writing" role="status">
            <RefreshCw className="spin" aria-hidden="true" /> Claude is writing and checking…
          </span>
        )}
      </div>
      {current.length === 0 && (
        <EmptyState title={writing ? "The story is being planned and written" : "No story yet today"}>
          {writing
            ? "The plan and its versions show here as soon as they are checked."
            : working > 0
              ? `${working} ${working === 1 ? "project has" : "projects have"} work to post about. The day's story is picked from them later; a day with nothing good gets no post.`
              : "No project that may be posted about has commits today. Push something, or sync GitHub."}
        </EmptyState>
      )}
      {current.map((story) => {
        const draft = liveDraft(story);
        return <StoryCard key={story.key} story={story} auto={draft ? view.auto[String(draft.id)] : undefined} posting={view.posting} />;
      })}
      {current.some((story) => story.versions.length > 0) && (
        <p className="bip-keys">
          With a story focused: <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> use that version · <kbd>←</kbd> <kbd>→</kbd> move between versions · <kbd>E</kbd> edit · <kbd>R</kbd> write again · <kbd>H</kbd> hold or release · <kbd>S</kbd> approve and schedule
        </p>
      )}
      <Candidates candidates={view.candidates} />
    </section>
  );
}

const VERDICT: Record<BipCandidate["verdict"], { label: string; tone: ChipTone }> = {
  picked: { label: "Picked", tone: "accent-soft" },
  cut: { label: "Cut", tone: "muted" },
  nothing: { label: "Nothing to post", tone: "muted" },
};

/** Each postable project's work so far today, folded: what changed, the number, the picture, and how the pick would go. */
function Candidates({ candidates }: { candidates: BipCandidate[] }) {
  if (candidates.length === 0) return null;
  return (
    <details className="bip-thinking bip-candidates">
      <summary>What could be posted today ({candidates.length} {candidates.length === 1 ? "project" : "projects"})</summary>
      {candidates.map((candidate) => {
        const verdict = VERDICT[candidate.verdict];
        const shot = candidate.media[0];
        return (
          <div key={candidate.project} className="bip-candidate">
            <div className="bip-candidate-main">
              <div className="bip-project-main">
                <span className="bip-project-name">{candidate.project}</span>
                <Chip tone={verdict.tone}>{verdict.label}</Chip>
                <span className="mono">{candidate.note}</span>
              </div>
              {candidate.changes.length > 0 && (
                <ul className="bip-list">
                  {candidate.changes.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              )}
              <p className="mono">
                {candidate.numbers.length > 0 ? `Number: ${candidate.numbers[0]}` : "No number yet"} · {candidate.media.length > 0 ? `${candidate.media.length} picture${candidate.media.length === 1 ? "" : "s"}` : "no picture"}
              </p>
            </div>
            {shot && (
              <a className="bip-thumb" href={mediaUrl(shot.path)} target="_blank" rel="noreferrer" title={shot.why}>
                <img src={mediaUrl(shot.path)} alt={shot.why} loading="lazy" />
              </a>
            )}
          </div>
        );
      })}
    </details>
  );
}
