import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { api, type BipProject } from "../../api";
import { count, relativeTime } from "../../format";
import { Fold } from "../../ui/Fold";
import { Switch } from "../../ui/Switch";

/** What is worth saying after the name: not active, private, what its posts did. The usual (active, public, nothing posted) says nothing. */
function facts(project: BipProject): string {
  return [
    project.status !== "active" ? project.status : null,
    project.is_private ? "private" : null,
    project.posts > 0 ? `${project.posts} posted${project.views > 0 ? `, ${count(project.views)} views` : ""}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Row({ project, onChange }: { project: BipProject; onChange: (may_post: boolean) => void }) {
  const last = project.pushed_at ?? project.last_commit_at;
  const said = facts(project);
  return (
    <tr data-inactive={project.status !== "active" || undefined}>
      <td className="grow">
        <strong className="setup-project-name">
          {project.link ? (
            <a className="link" href={project.link} target="_blank" rel="noreferrer">
              {project.name}
            </a>
          ) : (
            project.name
          )}
        </strong>
        {project.github_repo && project.github_repo.split("/").pop()?.toLowerCase() !== project.name.toLowerCase() && <span className="setup-repo">{project.github_repo}</span>}
        {said && <span className="setup-repo">{said}</span>}
      </td>
      <td className="num" title={last ?? undefined}>
        {last ? relativeTime(last) : "–"}
      </td>
      <td className="ctl">
        <Switch checked={project.may_post} label={`May post about ${project.name}`} onChange={onChange} />
      </td>
    </tr>
  );
}

function Table({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="setup-table-wrap">
      <table className="setup-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Project</th>
            <th scope="col" className="num">
              Last work
            </th>
            <th scope="col" className="ctl">
              May post
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** The repos from GitHub as a table: the ones worked on first, the paused ones behind a fold. */
export function Projects({ projects, action }: { projects: BipProject[]; /** "Sync GitHub now", for the empty state. */ action?: ReactNode }) {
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
  const row = (project: BipProject) => <Row key={project.id} project={project} onChange={(may_post) => change.mutate({ id: project.id, may_post })} />;
  if (projects.length === 0)
    return (
      <div className="setup-empty">
        <p className="quiet">No projects yet. Sync GitHub to add your repos.</p>
        {action}
      </div>
    );
  return (
    <section className="setup-part" aria-label="Repos from GitHub">
      {change.error && (
        <p className="error" role="alert">
          {change.error.message}
        </p>
      )}
      {active.length === 0 ? <p className="quiet">No active project. A repo becomes active when you push to it.</p> : <Table label="Projects">{active.map(row)}</Table>}
      {paused.length > 0 && (
        <>
          <button type="button" className="fold-toggle" aria-expanded={showPaused} aria-controls="bip-paused" onClick={() => setShowPaused(!showPaused)}>
            <ChevronRight aria-hidden="true" /> {paused.length} paused {paused.length === 1 ? "repo" : "repos"}
          </button>
          <Fold open={showPaused} id="bip-paused">
            <Table label="Paused repos">{paused.map(row)}</Table>
          </Fold>
        </>
      )}
    </section>
  );
}
