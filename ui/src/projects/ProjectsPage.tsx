import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { api } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { Alert } from "../kit/arc/Alert";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Skeleton } from "../ui/Skeleton";
import { AddProject } from "./AddProject";
import { NowBuilding } from "./NowBuilding";
import { ProjectCard } from "./ProjectCard";
import "./projects.css";

/** What you are building, what Asterick may read of it and post about, and where Build in public lives. */
export function ProjectsPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const list = projects.data;

  return (
    <div className="workspace">
      <WorkspaceHeader title="Projects" />
      <ScrollPage>
        <NowBuilding />
        <section className="project-list" aria-label="Your projects">
          {/* One heading per column, instead of a sentence beside every switch. */}
          {(projects.isLoading || (list?.length ?? 0) > 0) && (
            <div className="project-cols" aria-hidden="true">
              <span>{list ? `${list.length} ${list.length === 1 ? "project" : "projects"}` : "Projects"}</span>
              <span />
              <span title="Commit subjects count as context in chat">Reads repo</span>
              <span title="Drafts of build updates are allowed">May post</span>
            </div>
          )}
          {projects.error && (
            <Alert
              className="project-note"
              tone="danger"
              title={projects.error.message}
              action={
                <Button size="sm" variant="ghost" onClick={() => projects.refetch()}>
                  Try again
                </Button>
              }
            />
          )}
          {projects.isLoading &&
            [0, 1, 2].map((row) => (
              <div key={row} className="project project-wait" aria-hidden="true">
                <Skeleton width="30%" height={16} />
                <Skeleton width="70%" height={14} />
                <Skeleton width="45%" height={12} />
              </div>
            ))}
          {list?.map((project) => <ProjectCard key={project.id} project={project} />)}
          {list?.length === 0 && (
            <div className="project-note">
              <EmptyState title="No projects yet">Add the first one below. A name and one line are enough; a folder lets Asterick read its commits.</EmptyState>
            </div>
          )}
        </section>
        <AddProject />
        <p className="project-foot">
          Reads repo: commit subjects count as context in chat. May post: drafts of build updates are allowed. Projects sync from GitHub every few hours. What Claude wrote about them, and why, is in{" "}
          <Link className="link" to="/x">
            X Manager, Today
          </Link>
          .
        </p>
      </ScrollPage>
    </div>
  );
}
