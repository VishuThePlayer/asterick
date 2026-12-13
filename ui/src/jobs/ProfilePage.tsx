import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";

import { relativeTime } from "../format";
import { ScrollPage } from "../components/ScrollPage";
import { FileDropzone } from "../kit/arc/FileDropzone";
import { SkeletonList } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { jobsApi, type ProfileResponse } from "./api";
import { ProfileEditor } from "./ProfileEditor";

const SECTIONS = ["Resume", "Details", "Saved answers", "What the agent knows", "Memory"];
const RESUME_TYPES = ".pdf,.docx,.txt";
const anchor = (name: string) => `profile-${name.toLowerCase().replace(/\s+/g, "-")}`;

/** What the agent applies with: the resume, details and saved answers to edit, then the experience read from the resume and the memory. */
export function ProfilePage() {
  const profile = useQuery({ queryKey: ["job-engine", "profile"], queryFn: jobsApi.profile });
  const memory = useQuery({ queryKey: ["job-engine", "memory"], queryFn: jobsApi.globalMemory });

  return (
    <ScrollPage prose>
      <div className="profile-page">
      {profile.error && <p className="error">{profile.error.message}</p>}
      <SkeletonList loading={profile.isLoading}>
        {profile.data && (
          <div className="profile-page">
            <nav className="anchor-list" aria-label="Profile sections">
              {SECTIONS.map((name) => <a key={name} href={`#${anchor(name)}`} className="quiet">{name}</a>)}
            </nav>
            <ProfileSections data={profile.data} memory={memory.data} />
          </div>
        )}
      </SkeletonList>
      </div>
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
        {/* One row that is also the drop target; the agent attaches this exact file to applications. */}
        <FileDropzone accept={RESUME_TYPES} onFile={(file) => upload.mutate(file)} action={resume ? "Replace" : "Upload resume"} busy={upload.isPending} busyLabel="Reading the resume">
          <span className="file-drop-main">
            <FileText aria-hidden="true" />
            {resume ? (
              <>
                <a className="link file-drop-name" href={jobsApi.resumeFileUrl} target="_blank" rel="noreferrer noopener" title="Open the file">
                  {resume.fileName}
                </a>
                <span className="file-drop-when">read {relativeTime(resume.uploadedAt)}</span>
              </>
            ) : (
              <span className="quiet">No resume yet. Drop a PDF, DOCX or TXT here; the agent attaches this exact file.</span>
            )}
          </span>
        </FileDropzone>
      </section>

      <ProfileEditor key={`${resume?.uploadedAt ?? ""}`} profile={profile} />

      <section id={anchor("What the agent knows")} className="profile-section">
        <h2 className="section-title">What the agent knows</h2>
        {profile.experience.length === 0 && <p className="quiet">Nothing read from the resume yet.</p>}
        {profile.experience.map((role) => (
          <div key={`${role.company}-${role.title}`} className="experience">
            <p>
              <strong>{role.title}</strong> at {role.company}, {role.start} to {role.end}.
            </p>
            {role.bullets.length > 0 && <p>{role.bullets.join(" ")}</p>}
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
