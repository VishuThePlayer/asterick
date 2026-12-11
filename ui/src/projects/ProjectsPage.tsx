import { useQuery } from "@tanstack/react-query";

import { api } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { SkeletonList } from "../ui/Skeleton";
import { AddProject } from "./AddProject";
import { BuildInPublic } from "./BuildInPublic";
import { NowBuilding } from "./NowBuilding";
import { ProjectCard } from "./ProjectCard";
import "./projects.css";

/** What you are building, what Asterick may read of it and post about, and the series about building Asterick itself. */
export function ProjectsPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });

  return (
    <ScrollPage>
      <h1 className="page-title">Projects</h1>
      <NowBuilding />
      {projects.error && <p className="error">{projects.error.message}</p>}
      {projects.isLoading && <SkeletonList />}
      {projects.data?.map((project) => <ProjectCard key={project.id} project={project} />)}
      {projects.data?.length === 0 && <p className="quiet">No projects yet. Add one below.</p>}
      <AddProject />
      <BuildInPublic />
    </ScrollPage>
  );
}
