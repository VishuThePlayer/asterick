import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { Link } from "react-router";

import { api, mediaUrl, type BipCandidate, type BuildInPublicData } from "../../api";
import { useTasksRunning } from "../../shell/tasks";
import { Button } from "../../ui/Button";
import { Chip, type ChipTone } from "../../ui/Chip";
import { EmptyState } from "../../ui/EmptyState";
import { SkeletonList } from "../../ui/Skeleton";
import { useToast } from "../../ui/Toast";
import { StoryCard } from "../bip/StoryCard";
import { isPosted, isToday, liveDraft, slotTime } from "../bip/when";
import { Accordion } from "../../kit/arc/Accordion";
import { ChannelCard } from "../ChannelCard";
import "../bip.css";

/** How often the section reloads: often while Claude is writing, once a minute otherwise. */
const WRITING_POLL_MS = 5_000;
const IDLE_POLL_MS = 60_000;

export const BIP_KEY = ["build-in-public"];

export function useBuildInPublic() {
  const writing = useTasksRunning(["engine.made", "engine.version", "engine.retry", "draft.press"]);
  const query = useQuery({ queryKey: BIP_KEY, queryFn: api.buildInPublic, refetchInterval: writing ? WRITING_POLL_MS : IDLE_POLL_MS });
  return { query, writing };
}

export function useSyncGithub() {
  const toast = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.syncGithub,
    onSuccess: async (done) => {
      toast.show({ message: `GitHub: ${done.repos} repos, ${done.added} new, ${done.commits} new commits.`, duration: 5000 });
      await queryClient.invalidateQueries({ queryKey: BIP_KEY });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (error: Error) => toast.show({ message: error.message, tone: "error" }),
  });
}

type Story = BuildInPublicData["stories"][number];

/** A story belongs to Today while it is from today or its post has not gone out and can still be changed. */
function isCurrent(story: Story, view: BuildInPublicData): boolean {
  if (isToday(story.created_at)) return true;
  const draft = liveDraft(story);
  return draft !== null && !isPosted(draft) && view.auto[String(draft.id)] !== undefined;
}

export const hasWork = (story: Story) => story.drafts.length > 0 || story.versions.length > 0 || story.verdicts.length > 0 || story.skipped !== null || story.engine_note !== null;

/** The stories of earlier days, for History on Posts. */
export const pastStories = (view: BuildInPublicData) => view.stories.filter((story) => hasWork(story) && !isCurrent(story, view));

/** Project posts that went out today, counted from the stories when the server does not count them. */
const postedToday = (view: BuildInPublicData) => view.stories.flatMap((story) => story.drafts).filter((draft) => isPosted(draft) && draft.posted_at !== null && isToday(draft.posted_at)).length;

/**
 * Today's story with its plan, versions and post time; the Posts mode; and, unless the page shows it elsewhere
 * (Today's aside), what could be posted today.
 */
export function BuildInPublicSection({ candidates = true }: { candidates?: boolean }) {
  const { query, writing } = useBuildInPublic();
  const sync = useSyncGithub();
  const view = query.data;
  const current = view?.stories.filter((story) => hasWork(story) && isCurrent(story, view)) ?? [];
  const working = view?.candidates.filter((candidate) => candidate.verdict !== "nothing").length ?? 0;

  return (
    <section className="x-section" aria-labelledby="today-bip">
      <ChannelCard
        channel="posts"
        title="Build in public"
        titleId="today-bip"
        status={
          writing && (
            <span className="bip-writing" role="status">
              <span className="thinking-beam" aria-hidden="true" /> Claude is writing and checking…
            </span>
          )
        }
        sentFallback={view ? postedToday(view) : null}
        capFallback={view?.posting.per_day ?? null}
      >
        {(data) => {
          const slot = view?.posting.next_slot ?? data.posts_next_slot;
          return (
            <>
              <span>Next slot {slot ? slotTime(slot) : "none in 36 h"}</span>
              {view && <span>A draft rests {view.posting.hold_minutes} min first</span>}
              {data.settings.posts.press === "schedule" ? (
                <span>Scheduled on X at least {data.settings.posts.lead_minutes} min ahead</span>
              ) : (
                <span className="attention-text agent-fact-shown" title="press in asterick.toml">
                  <TriangleAlert aria-hidden="true" /> This server presses Post, not Schedule
                </span>
              )}
              <Link className="link" to="/x/setup#automation">
                Limits
              </Link>
            </>
          );
        }}
      </ChannelCard>

      {query.isLoading && <SkeletonList rows={2} height={120} />}
      {query.error && !view && (
        <EmptyState title="Build in public could not load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
          {query.error.message}
        </EmptyState>
      )}
      {query.error && view && (
        <p className="error" role="alert">
          Could not refresh: {query.error.message}. Showing what was loaded before.
        </p>
      )}

      {view && current.length === 0 && (
        <EmptyState
          title={writing ? "The story is being planned and written" : "No story yet today"}
          action={
            !writing && working === 0 ? (
              <Button size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
                Sync GitHub now
              </Button>
            ) : undefined
          }
        >
          {writing
            ? "The plan and its versions show here as soon as they are checked."
            : working > 0
              ? `${working} ${working === 1 ? "project has" : "projects have"} work to post about. The day's story is picked from them later; a day with nothing good gets no post.`
              : "No project that may be posted about has commits today. Push something, or sync GitHub."}
        </EmptyState>
      )}
      {view &&
        current.map((story) => {
          const draft = liveDraft(story);
          return <StoryCard key={story.key} story={story} auto={draft ? view.auto[String(draft.id)] : undefined} posting={view.posting} />;
        })}
      {current.some((story) => story.versions.length > 0) && (
        <p className="bip-keys">
          A focused story takes keys: <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> use a version, <kbd>S</kbd> approve and schedule. Press <kbd>?</kbd> for all of them.
        </p>
      )}
      {view && candidates && <Candidates candidates={view.candidates} />}
    </section>
  );
}

/** What could be posted today, on its own, for a page that shows it apart from the story (Today's aside). */
export function BipCandidates() {
  const view = useBuildInPublic().query.data;
  return view ? <Candidates candidates={view.candidates} /> : null;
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
    <Accordion
      className="bip-candidates"
      label="What could be posted today"
      items={[
        {
          id: "candidates",
          title: "What could be posted today",
          meta: `${candidates.length} ${candidates.length === 1 ? "project" : "projects"}`,
          content: (
            <>
              {candidates.map((candidate) => {
                const verdict = VERDICT[candidate.verdict];
                const shot = candidate.media[0];
                return (
                  <div key={candidate.project} className="bip-candidate">
                    <div className="bip-candidate-main">
                      <div className="bip-project-main">
                        <span className="bip-project-name">{candidate.project}</span>
                        <Chip tone={verdict.tone}>{verdict.label}</Chip>
                        <span className="quiet">{candidate.note}</span>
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
            </>
          ),
        },
      ]}
    />
  );
}
