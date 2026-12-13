import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { api, type Commit, type Project } from "../api";
import { ago } from "../format";
import { Accordion } from "../kit/arc/Accordion";
import { ActionButton } from "../kit/arc/ActionButton";
import { Alert } from "../kit/arc/Alert";
import { TreeView, type TreeNode } from "../kit/arc/TreeView";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { IconButton } from "../ui/IconButton";
import { Skeleton } from "../ui/Skeleton";
import { Switch } from "../ui/Switch";

const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
const weekday = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const count = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

/**
 * One project as a row: its name and line, the facts of its repository, and the two switches under the list's
 * column headings. Refresh and Remove wait for the pointer or the keyboard; the build log is folded under it.
 */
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
  const reads = hasRepo && project.read_repo;
  const error = change.error ?? read.error ?? remove.error;

  const facts = [
    project.github_repo ? `GitHub ${project.github_repo}` : project.repo_path,
    project.github_repo ? project.language : null,
    project.github_repo && project.repo_path ? "local clone" : null,
    reads ? (project.last_read_at ? `read ${ago(project.last_read_at)}` : "not read yet") : null,
    reads && project.last_commit_at ? `last commit ${day(project.last_commit_at)}` : null,
  ].filter(Boolean);

  /** The quiet line of facts. A project with no commits says so here, instead of on a line of its own. */
  const line = (extra?: string) =>
    facts.length > 0 || extra ? (
      <p className="project-facts">
        {[...facts, extra].filter(Boolean).join(" · ")}
        {project.dropped > 0 && <span title="Commits that matched your never-mention list are not stored"> · {project.dropped} left out</span>}
      </p>
    ) : null;

  return (
    <section className="project" aria-label={project.name}>
      <div className="project-row">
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
          {project.is_private && (
            <Chip tone="outline" title="Private repos are never posted about unless you switch May post on">
              private
            </Chip>
          )}
        </h2>
        <div className="project-actions">
          {reads && (
            <ActionButton
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              label="Refresh"
              pendingLabel="Reading"
              successLabel={read.data ? `${count(read.data.new, "new commit")}${read.data.dropped > 0 ? `, ${read.data.dropped} left out` : ""}` : "Read"}
              onAction={() => read.mutateAsync()}
              onActionError={() => undefined}
              title={`Read ${project.name}'s commits again now`}
            />
          )}
          {confirming ? (
            <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()} onBlur={() => setConfirming(false)} autoFocus>
              Remove?
            </Button>
          ) : (
            <IconButton icon={Trash2} size="sm" label={`Remove ${project.name}`} onClick={() => setConfirming(true)} />
          )}
        </div>
        <span className="project-cell">{hasRepo ? <Switch checked={project.read_repo} label={`Read ${project.name}'s repository`} onChange={(read_repo) => change.mutate({ read_repo })} /> : <span title="No repository is linked to this project">–</span>}</span>
        <span className="project-cell">
          <Switch checked={project.may_post} label={`May post about ${project.name}`} onChange={(may_post) => change.mutate({ may_post })} />
        </span>
      </div>
      {project.summary && <p className="project-summary">{project.summary}</p>}
      <Alert tone="danger" open={Boolean(error)} title={error?.message ?? ""} />
      {reads && <BuildLog id={project.id} name={project.name} facts={line} />}
      {!reads && line()}
    </section>
  );
}

/** The last 14 days of commit subjects, as Asterick stored them: scrubbed, with folders and line counts and no file names. Folded; inside, one branch per day. */
function BuildLog({ id, name, facts }: { id: number; name: string; facts: (extra?: string) => ReactNode }) {
  const commits = useQuery({ queryKey: ["activity", id], queryFn: () => api.projectActivity(id) });
  const rows = commits.data ?? [];

  if (commits.isLoading) {
    return (
      <>
        {facts()}
        <div className="project-log-wait">
          <Skeleton width="55%" height={14} />
        </div>
      </>
    );
  }
  if (commits.error) {
    return (
      <>
        {facts()}
        <Alert
          className="project-log-error"
          tone="danger"
          title="The build log could not be read"
          action={
            <Button size="sm" variant="ghost" onClick={() => commits.refetch()}>
              Try again
            </Button>
          }
        />
      </>
    );
  }
  if (rows.length === 0) return facts("no commits in 14 days");

  const byDay = new Map<string, Commit[]>();
  for (const commit of rows) byDay.set(weekday(commit.committed_at), [...(byDay.get(weekday(commit.committed_at)) ?? []), commit]);
  const nodes: TreeNode[] = [...byDay].map(([date, list]) => ({
    id: date,
    label: date,
    meta: `${count(list.length, "commit")} · +${list.reduce((sum, one) => sum + one.added, 0).toLocaleString()} −${list.reduce((sum, one) => sum + one.removed, 0).toLocaleString()}`,
    children: list.map((commit) => ({ id: commit.hash, label: commit.subject, meta: `${commit.areas.join(", ")} · +${commit.added} −${commit.removed}` })),
  }));
  const latest = rows[0];
  // The newest day opens with the log unless it is a long one; the latest subject is on the fold either way.
  const first = nodes[0];

  return (
    <>
      {facts()}
      <Accordion
        className="project-log"
        label={`${name}: build log`}
        items={[
          {
            id: "log",
            title: (
              <span className="project-log-title">
                Build log
                {latest && <span className="project-log-latest">{latest.subject}</span>}
              </span>
            ),
            meta: `${count(rows.length, "commit")} in 14 days`,
            content: (open) => open && <TreeView aria-label={`${name}: commits by day`} nodes={nodes} defaultExpandedIds={first && (first.children?.length ?? 0) <= 10 ? [first.id] : []} />,
          },
        ]}
      />
    </>
  );
}
