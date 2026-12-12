import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { api, mediaUrl, type BipCandidate, type BipDraft, type BipProject, type BipStory } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { ago, count } from "../format";
import { Button } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { SkeletonList } from "../ui/Skeleton";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import "./bip.css";

/** Projects from GitHub, what could be posted about them today, what Claude wrote, and why. */
export function BuildInPublic() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const data = useQuery({ queryKey: ["build-in-public"], queryFn: api.buildInPublic, refetchInterval: 60_000 });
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
  const made = view?.stories.filter((story) => story.drafts.length > 0 || story.verdicts.length > 0 || story.skipped) ?? [];
  const posted = view?.stories.flatMap((story) => story.drafts.filter((draft) => draft.status === "posted" || draft.autopilot === "posted").map((draft) => ({ story, draft }))) ?? [];

  return (
    <ScrollPage wide>
      <div className="section-head">
        <h2 className="section-title">Build in public</h2>
        <Button size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
          Sync GitHub now
        </Button>
      </div>
      <p className="quiet">
        Your repos come from GitHub every few hours. Each day Claude looks at what changed in the projects you allow it to post about, picks at most one story, writes versions, and a strict editor lets one through or none. Everything it thought is here.
      </p>
      {data.error && <p className="error">{data.error.message}</p>}
      {data.isLoading && <SkeletonList rows={4} height={48} />}
      {view && (
        <>
          <Projects projects={view.projects} />
          <Candidates candidates={view.candidates} />
          <section className="bip-section" aria-label="Stories and drafts">
            <h3 className="section-title">Stories and drafts</h3>
            {made.length === 0 && <p className="quiet">Nothing made yet. A day with nothing worth a post gets no post, and that is shown here as a skipped day.</p>}
            {made.map((story) => (
              <Story key={story.key} story={story} />
            ))}
          </section>
          <section className="bip-section" aria-label="Posts made">
            <h3 className="section-title">Posts made</h3>
            {posted.length === 0 && <p className="quiet">No project post has gone out yet.</p>}
            {posted.map(({ story, draft }) => (
              <div key={draft.id} className="bip-posted">
                <p className="bip-text">{draft.text}</p>
                <span className="mono muted">
                  {story.project ?? story.kind} · {draft.posted_at ? ago(draft.posted_at) : "posted"} · {draft.views === null ? "views not read yet" : `${count(draft.views)} views`}
                </span>
                <Thinking draft={draft} />
              </div>
            ))}
          </section>
        </>
      )}
    </ScrollPage>
  );
}

function postStatus(project: BipProject): { label: string; tone: ChipTone } {
  if (project.posts > 0) return { label: `${project.posts} posted`, tone: "accent-soft" };
  if (!project.may_post) return { label: project.is_private ? "private, not posted about" : "posting off", tone: "muted" };
  if (project.status !== "active") return { label: "inactive", tone: "muted" };
  return { label: "ready, nothing posted yet", tone: "info" };
}

function Projects({ projects }: { projects: BipProject[] }) {
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: ({ id, may_post }: { id: number; may_post: boolean }) => api.updateProject(id, { may_post }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["build-in-public"] });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const sorted = [...projects].sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || (b.pushed_at ?? "").localeCompare(a.pushed_at ?? ""));
  return (
    <section className="bip-section" aria-label="Projects">
      <h3 className="section-title">Projects from GitHub</h3>
      {change.error && <p className="error">{change.error.message}</p>}
      <ul className="bip-projects">
        {sorted.map((project) => {
          const status = postStatus(project);
          const last = project.pushed_at ?? project.last_commit_at;
          return (
            <li key={project.id} className="bip-project" data-inactive={project.status !== "active" || undefined}>
              <div className="bip-project-main">
                <span className="bip-project-name">
                  {project.link ? (
                    <a className="link" href={project.link} target="_blank" rel="noreferrer">
                      {project.name}
                    </a>
                  ) : (
                    project.name
                  )}
                </span>
                {project.is_private && <Chip tone="outline">private</Chip>}
                <Chip tone={project.status === "active" ? "accent-soft" : "muted"}>{project.status}</Chip>
                <Chip tone={status.tone}>{status.label}</Chip>
                <span className="mono muted">
                  {last ? `last activity ${ago(last)}` : "no activity read"}
                  {project.views > 0 && ` · ${count(project.views)} views on its posts`}
                </span>
              </div>
              <label className="bip-switch">
                <Switch checked={project.may_post} label={`May post about ${project.name}`} onChange={(may_post) => change.mutate({ id: project.id, may_post })} />
                May post
              </label>
            </li>
          );
        })}
        {projects.length === 0 && <li className="quiet">No projects yet. The first GitHub sync adds them.</li>}
      </ul>
    </section>
  );
}

const VERDICT: Record<BipCandidate["verdict"], { label: string; tone: ChipTone }> = {
  picked: { label: "Picked", tone: "accent-soft" },
  cut: { label: "Cut", tone: "muted" },
  nothing: { label: "Nothing to post", tone: "muted" },
};

/** Each postable project's work so far today: what changed, the number, the picture, and how the pick would go. */
function Candidates({ candidates }: { candidates: BipCandidate[] }) {
  return (
    <section className="bip-section" aria-label="Today's candidates">
      <h3 className="section-title">Today's candidates</h3>
      {candidates.length === 0 && <p className="quiet">No project that may be posted about has commits today.</p>}
      {candidates.map((candidate) => {
        const verdict = VERDICT[candidate.verdict];
        return (
          <div key={candidate.project} className="bip-candidate">
            <div className="bip-project-main">
              <span className="bip-project-name">{candidate.project}</span>
              <Chip tone={verdict.tone}>{verdict.label}</Chip>
              <span className="mono muted">{candidate.note}</span>
            </div>
            {candidate.changes.length > 0 && (
              <ul className="bip-list">
                {candidate.changes.map((change) => (
                  <li key={change}>{change}</li>
                ))}
              </ul>
            )}
            <p className="mono muted">
              {candidate.numbers.length > 0 ? `Number: ${candidate.numbers[0]}` : "No number yet"} · {candidate.media.length > 0 ? `${candidate.media.length} picture${candidate.media.length === 1 ? "" : "s"}` : "no picture"}
            </p>
            {candidate.media.slice(0, 1).map((file) => (
              <img key={file.path} className="bip-shot" src={mediaUrl(file.path)} alt={file.why} loading="lazy" />
            ))}
          </div>
        );
      })}
    </section>
  );
}

const KIND: Record<string, string> = { shiplog: "Ship log", weekly: "Weekly post", thread: "Weekly thread", week: "Week plan", encore: "Encore" };

function Story({ story }: { story: BipStory }) {
  const label = KIND[story.kind] ?? story.kind;
  return (
    <article className="bip-story">
      <header className="bip-project-main">
        <span className="bip-project-name">{story.skipped ? `${label}: nothing to post` : story.title}</span>
        <span className="mono muted">
          {label}
          {story.project ? ` · ${story.project}` : ""} · {ago(story.created_at)}
        </span>
      </header>
      {story.skipped && <p className="quiet">Skipped: {story.skipped}</p>}
      {story.thinking && (
        <details className="bip-thinking">
          <summary>Why this story, and what was cut</summary>
          <p className="bip-prose">{story.thinking}</p>
        </details>
      )}
      {story.facts.length > 0 && (
        <details className="bip-thinking">
          <summary>What changed ({story.facts.length} facts)</summary>
          <ul className="bip-list">
            {story.facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          {story.media.map((file) => (
            <img key={file.path} className="bip-shot" src={mediaUrl(file.path)} alt={file.why} loading="lazy" />
          ))}
        </details>
      )}
      {story.verdicts.map((verdict) => (
        <details key={verdict.created_at} className="bip-thinking" open={verdict.outcome === "rejected"}>
          <summary>Strict editor: {verdict.outcome === "picked" ? "let one through" : "turned all of them down"}</summary>
          {verdict.reasoning && <p className="bip-prose">{verdict.reasoning}</p>}
          {verdict.detail && <p className="bip-prose muted">{verdict.outcome === "picked" ? `Edits asked for: ${verdict.detail}` : `Why each failed: ${verdict.detail}`}</p>}
        </details>
      ))}
      {story.drafts.map((draft) => (
        <Draft key={draft.id} draft={draft} />
      ))}
      {story.engine_note && story.drafts.length === 0 && story.verdicts.length === 0 && <p className="quiet">No draft: {story.engine_note}</p>}
    </article>
  );
}

function draftState(draft: BipDraft): { label: string; tone: ChipTone } {
  if (draft.status === "posted" || draft.autopilot === "posted") return { label: "Posted", tone: "accent-soft" };
  if (draft.status === "rejected") return { label: draft.closed_reason ? `Rejected: ${draft.closed_reason}` : "Rejected", tone: "muted" };
  if (draft.autopilot === "scheduled" || draft.autopilot === "sent") return { label: "Scheduled", tone: "info" };
  if (draft.status === "approved") return { label: "Approved", tone: "info" };
  return { label: "Waiting in Suggestions", tone: "outline" };
}

function Draft({ draft }: { draft: BipDraft }) {
  const state = draftState(draft);
  return (
    <div className="bip-draft">
      <p className="bip-text">{draft.text}</p>
      <div className="bip-project-main">
        <Chip tone={state.tone}>{state.label}</Chip>
        {draft.score !== null && <span className="mono muted">score {draft.score.toFixed(1)}</span>}
        {draft.views !== null && <span className="mono muted">{count(draft.views)} views</span>}
        {draft.media_kind && <span className="mono muted">{draft.media_kind === "file" ? "with a picture of yours" : draft.media_kind}</span>}
      </div>
      <Thinking draft={draft} />
    </div>
  );
}

/** Claude's thinking behind one draft, in a collapsible block. */
function Thinking({ draft }: { draft: BipDraft }) {
  if (!draft.reasoning && !draft.editor_reasoning && !draft.editor_critique && !draft.reviewer_note) return null;
  return (
    <details className="bip-thinking">
      <summary>Claude's thinking</summary>
      {draft.reasoning && (
        <>
          <h4 className="bip-label">The writer</h4>
          <p className="bip-prose">{draft.reasoning}</p>
        </>
      )}
      {draft.editor_reasoning && (
        <>
          <h4 className="bip-label">The editor passed it because</h4>
          <p className="bip-prose">{draft.editor_reasoning}</p>
        </>
      )}
      {draft.editor_critique && (
        <>
          <h4 className="bip-label">The editor's critique</h4>
          <p className="bip-prose">{draft.editor_critique}</p>
        </>
      )}
      {draft.reviewer_note && (
        <>
          <h4 className="bip-label">The reviewer's note</h4>
          <p className="bip-prose">{draft.reviewer_note}</p>
        </>
      )}
    </details>
  );
}
