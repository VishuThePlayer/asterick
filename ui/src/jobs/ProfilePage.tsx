import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";

import { relativeTime } from "../format";
import { ScrollPage } from "../components/ScrollPage";
import { buttonClass } from "../ui/Button";
import { SkeletonList } from "../ui/Skeleton";
import { jobsApi, type ProfileResponse } from "./api";

const SECTIONS = ["Resume", "Details", "Saved answers", "Experience", "Memory"];
const anchor = (name: string) => `profile-${name.toLowerCase().replace(/\s+/g, "-")}`;

/** What the agent applies with, read-only for now: the resume, details, saved answers, experience and memory. */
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
  const details = [
    ["Name", profile.fullName],
    ["Email", profile.email],
    ["Phone", profile.phone],
    ["Location", profile.location],
    ["Headline", profile.headline],
    ["Experience", profile.yearsExperience ? `${profile.yearsExperience} yrs` : ""],
    ["Skills", profile.skills.join(", ")],
    ["Target roles", profile.targetRoles.join(", ")],
    ["Links", profile.links.join(", ")],
    ["Summary", profile.summary],
  ].filter(([, value]) => value);
  const answers = Object.entries(profile.answers).filter(([, value]) => value);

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
          <p className="quiet">No resume uploaded yet.</p>
        )}
      </section>

      <section id={anchor("Details")} className="profile-section">
        <h2 className="section-title">Details</h2>
        <dl className="facts">
          {details.map(([name, value]) => <div key={name}><dt className="mono">{name}</dt><dd>{value}</dd></div>)}
        </dl>
      </section>

      <section id={anchor("Saved answers")} className="profile-section">
        <h2 className="section-title">Saved answers</h2>
        {answers.length === 0 ? <p className="quiet">No answers saved yet.</p> : (
          <dl className="facts">
            {answers.map(([question, answer]) => <div key={question}><dt className="mono">{question}</dt><dd>{answer}</dd></div>)}
          </dl>
        )}
      </section>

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
