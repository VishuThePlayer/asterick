import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";

import { api, type Commit, type Project } from "../api";
import { ago } from "../format";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";

const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

/** One project: its public face, the two switches that decide what Asterick may do with its repo, and what was shipped lately. */
export function ProjectCard({ project }: { project: Project }) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["projects"] });
  const change = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateProject>[1]) => api.updateProject(project.id, patch),
    onSuccess: refresh,
  });
  const read = useMutation({
    mutationFn: () => api.refreshProject(project.id),
    onSuccess: async () => {
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["activity", project.id] });
    },
  });
  const remove = useMutation({ mutationFn: () => api.deleteProject(project.id), onSuccess: refresh });
  const [confirming, setConfirming] = useState(false);
  const hasRepo = project.repo_path !== null || project.github_repo !== null;

  return (
    <section className="project">
      <header className="project-head">
        <h2 className="project-name">
          {project.link ? (
            <a className="link" href={project.link} target="_blank" rel="noreferrer">
              {project.name}
            </a>
          ) : (
            project.name
          )}
          {/* An active project is the normal case and gets no label. */}
          {project.status !== "active" && <Chip tone="muted">{project.status}</Chip>}
          {project.is_private && <Chip tone="outline" title="Private repos are never posted about unless you switch May post on">private</Chip>}
        </h2>
        {confirming ? (
          <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()} onBlur={() => setConfirming(false)} autoFocus>
            Remove?
          </Button>
        ) : (
          <IconButton icon={Trash2} size="sm" label={`Remove ${project.name}`} onClick={() => setConfirming(true)} />
        )}
      </header>
      {project.summary && <p className="project-summary">{project.summary}</p>}
      {hasRepo && (
        <p className="mono muted">
          {project.github_repo ? `GitHub ${project.github_repo}${project.language ? ` · ${project.language}` : ""}` : project.repo_path}
          {project.github_repo && project.repo_path ? " · local clone" : ""}
        </p>
      )}

      <div className="project-switches">
        {hasRepo && (
          <label className="project-switch">
            <Switch checked={project.read_repo} label={`Read ${project.name}'s repository`} onChange={(read_repo) => change.mutate({ read_repo })} />
            Read repo: commit subjects count as context in chat
          </label>
        )}
        <label className="project-switch">
          <Switch checked={project.may_post} label={`May post about ${project.name}`} onChange={(may_post) => change.mutate({ may_post })} />
          May post about this: drafts of build updates are allowed
        </label>
      </div>

      {hasRepo && project.read_repo && (
        <div className="project-read">
          <span className="mono">
            {project.last_read_at ? `Read ${ago(project.last_read_at)}` : "Not read yet"}
            {project.last_commit_at && ` · last commit ${day(project.last_commit_at)}`}
            {project.dropped > 0 && ` · ${project.dropped} left out: matched your never-mention list`}
          </span>
          <Button size="sm" variant="ghost" icon={RefreshCw} loading={read.isPending} onClick={() => read.mutate()}>
            Refresh
          </Button>
        </div>
      )}
      {(change.error ?? read.error ?? remove.error) && <p className="error">{(change.error ?? read.error ?? remove.error)?.message}</p>}
      {hasRepo && project.read_repo && <Activity id={project.id} />}
    </section>
  );
}

/** The last 14 days of commit subjects by day, as Asterick stored them: scrubbed, with folders and line counts and no file names. */
function Activity({ id }: { id: number }) {
  const commits = useQuery({ queryKey: ["activity", id], queryFn: () => api.projectActivity(id) });
  const [all, setAll] = useState(false);
  const rows = commits.data ?? [];
  const shown = all ? rows : rows.slice(0, 8);
  const byDay = new Map<string, Commit[]>();
  for (const commit of shown) byDay.set(day(commit.committed_at), [...(byDay.get(day(commit.committed_at)) ?? []), commit]);

  if (commits.isLoading) return null;
  if (rows.length === 0) return <p className="quiet">No commits in the last 14 days.</p>;
  const latest = rows[0];
  return (
    <details className="activity">
      <summary>
        Build log, {rows.length} {rows.length === 1 ? "commit" : "commits"} in 14 days{latest ? `. Latest: ${latest.subject}` : ""}
      </summary>
      {[...byDay].map(([date, list]) => (
        <div key={date} className="activity-day">
          <span className="mono">{date}</span>
          <ul>
            {list.map((commit) => (
              <li key={commit.hash}>
                <span>{commit.subject}</span>
                <span className="mono muted">
                  {commit.areas.join(", ")} · +{commit.added} −{commit.removed}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {rows.length > 8 && (
        <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      )}
    </details>
  );
}
