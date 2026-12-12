import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { api, type BipProject } from "../../api";
import { ago, count } from "../../format";
import { Chip, type ChipTone } from "../../ui/Chip";
import { Switch } from "../../ui/Switch";

function postStatus(project: BipProject): { label: string; tone: ChipTone } {
  if (project.posts > 0) return { label: `${project.posts} posted`, tone: "accent-soft" };
  if (!project.may_post) return { label: project.is_private ? "private, not posted about" : "posting off", tone: "muted" };
  if (project.status !== "active") return { label: project.status, tone: "muted" };
  return { label: "ready, nothing posted yet", tone: "info" };
}

function Row({ project, onChange }: { project: BipProject; onChange: (may_post: boolean) => void }) {
  const status = postStatus(project);
  const last = project.pushed_at ?? project.last_commit_at;
  return (
    <li className="bip-project" data-inactive={project.status !== "active" || undefined}>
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
        <Chip tone={status.tone}>{status.label}</Chip>
        <span className="mono">
          {last ? `last activity ${ago(last)}` : "no activity read"}
          {project.views > 0 && ` · ${count(project.views)} views on its posts`}
        </span>
      </div>
      <label className="bip-switch">
        <Switch checked={project.may_post} label={`May post about ${project.name}`} onChange={onChange} />
        May post
      </label>
    </li>
  );
}

/** The repos from GitHub: the ones worked on first, the paused ones behind a toggle. */
export function Projects({ projects }: { projects: BipProject[] }) {
  const queryClient = useQueryClient();
  const [showPaused, setShowPaused] = useState(false);
  const change = useMutation({
    mutationFn: ({ id, may_post }: { id: number; may_post: boolean }) => api.updateProject(id, { may_post }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["build-in-public"] });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const byActivity = (a: BipProject, b: BipProject) => Number(b.may_post) - Number(a.may_post) || (b.pushed_at ?? "").localeCompare(a.pushed_at ?? "");
  const active = projects.filter((project) => project.status === "active").sort(byActivity);
  const paused = projects.filter((project) => project.status !== "active").sort(byActivity);
  const postable = active.filter((project) => project.may_post).length;
  const row = (project: BipProject) => <Row key={project.id} project={project} onChange={(may_post) => change.mutate({ id: project.id, may_post })} />;
  return (
    <section className="x-sub" aria-labelledby="bip-projects">
      <div className="section-head">
        <h3 id="bip-projects" className="x-sub-title">
          Repos from GitHub
        </h3>
        <span className="mono">
          {active.length} active · {postable} may be posted about
        </span>
      </div>
      {change.error && (
        <p className="error" role="alert">
          {change.error.message}
        </p>
      )}
      {projects.length === 0 ? (
        <p className="quiet">No projects yet. Sync GitHub to add your repos.</p>
      ) : (
        <>
          {active.length === 0 ? <p className="quiet">No active project. A repo becomes active when you push to it.</p> : <ul className="bip-projects">{active.map(row)}</ul>}
          {paused.length > 0 && (
            <>
              <button type="button" className="bip-toggle" aria-expanded={showPaused} aria-controls="bip-paused" onClick={() => setShowPaused(!showPaused)}>
                {showPaused ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                Paused ({paused.length})
              </button>
              {showPaused && (
                <ul id="bip-paused" className="bip-projects">
                  {paused.map(row)}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
