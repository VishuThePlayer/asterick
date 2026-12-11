import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";

import { relativeTime } from "../format";
import { ScrollPage } from "../components/ScrollPage";
import { buttonClass } from "../ui/Button";
import { SkeletonList } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { jobsApi, type ProfileResponse } from "./api";
import { ProfileEditor } from "./ProfileEditor";

const SECTIONS = ["Resume", "Details", "Saved answers", "Experience", "Memory"];
const RESUME_TYPES = ".pdf,.docx,.txt";
const anchor = (name: string) => `profile-${name.toLowerCase().replace(/\s+/g, "-")}`;

/** What the agent applies with: the resume, details and saved answers to edit, then the experience read from the resume and the memory. */
export function ProfilePage() {
  const profile = useQuery({ queryKey: ["job-engine", "profile"], queryFn: jobsApi.profile });
  const memory = useQuery({ queryKey: ["job-engine", "memory"], queryFn: jobsApi.globalMemory });

  return (
    <ScrollPage>
      {profile.error && <p className="error">{profile.error.message}</p>}
      {profile.isLoading && <SkeletonList />}
      {profile.data && (
        <>
          <nav className="anchor-list" aria-label="Profile sections">
            {SECTIONS.map((name) => <a key={name} href={`#${anchor(name)}`} className="quiet">{name}</a>)}
          </nav>
          <ProfileSections data={profile.data} memory={memory.data} />
        </>
      )}
    </ScrollPage>
  );
}

function ProfileSections({ data, memory }: { data: ProfileResponse; memory: string | undefined }) {
  const { profile, resume } = data;
  const toast = useToast();
  const queryClient = useQueryClient();
  const upload = useMutation({
    mutationFn: (file: File) => jobsApi.uploadResume(file),
    onSuccess: () => {
      toast.show({ message: "Profile read from the resume. Check the details below." });
      return queryClient.invalidateQueries({ queryKey: ["job-engine", "profile"] });
    },
    onError: (error) => toast.show({ message: `Resume upload failed: ${error.message}`, tone: "error" }),
  });

  return (
    <>
      <section id={anchor("Resume")} className="profile-section">
        <h2 className="section-title">Resume</h2>
        {resume ? (
          <div className="file-card">
            <FileText aria-hidden="true" />
            <div>
              <p>{resume.fileName}</p>
              <p className="mono">Uploaded {relativeTime(resume.uploadedAt)}</p>
            </div>
            <a className={buttonClass({ size: "sm" })} href={jobsApi.resumeFileUrl} target="_blank" rel="noreferrer noopener">View</a>
          </div>
        ) : (
          <p className="quiet">No resume uploaded yet. The agent attaches this exact file to applications.</p>
        )}
        <label className={buttonClass({ size: "sm" })} aria-disabled={upload.isPending}>
          {upload.isPending ? "Reading the resume…" : resume ? "Replace resume" : "Upload resume"}
          <input
            className="sr-only"
            type="file"
            accept={RESUME_TYPES}
            disabled={upload.isPending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) upload.mutate(file);
              event.target.value = "";
            }}
          />
        </label>
      </section>

      <ProfileEditor key={`${resume?.uploadedAt ?? ""}`} profile={profile} />

      <section id={anchor("Experience")} className="profile-section">
        <h2 className="section-title">Experience</h2>
        {profile.experience.length === 0 && <p className="quiet">Nothing extracted from the resume yet.</p>}
        {profile.experience.map((role) => (
          <div key={`${role.company}-${role.title}`} className="experience">
            <p>{role.title} · {role.company} <span className="mono">{role.start} – {role.end}</span></p>
            <ul className="reasons">{role.bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}</ul>
          </div>
        ))}
      </section>

      <section id={anchor("Memory")} className="profile-section">
        <h2 className="section-title">Memory</h2>
        <pre className="memory">{memory?.trim() || "Empty."}</pre>
      </section>
    </>
  );
}
