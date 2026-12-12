import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { api, type SkillMeta } from "../api";
import { Markdown } from "../components/Markdown";
import { ScrollPage } from "../components/ScrollPage";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { SkeletonList } from "../ui/Skeleton";
import "./skills.css";

const GROUPS: { ability: SkillMeta["ability"]; title: string; intro: string }[] = [
  { ability: "core", title: "Core", intro: "Every agent can read these." },
  { ability: "x", title: "X", intro: "Read by the X Manager, and by the writer and reply stages of the post engine." },
  { ability: "jobs", title: "Jobs", intro: "In jobs/skills. The job engine reads the same files." },
];

/** The playbooks the agent reads before a task. Files on disk, edited by hand for now. */
export function SkillsPage() {
  const skills = useQuery({ queryKey: ["skills"], queryFn: api.skills });
  const [open, setOpen] = useState<string | null>(null);
  const data = skills.data;

  return (
    <ScrollPage>
      <h1 className="page-title">Skills</h1>
      <p className="quiet">
        A skill is a Markdown playbook. The agent sees a one-line index of them and reads the one that matches the task. Skills live in <code>skills/</code>, tracked by git.
      </p>
      {data && (
        <p className="mono skill-budget">
          Skill index: {data.index_lines} of {data.index_limit} lines, {data.index_tokens} tokens in every chat request
        </p>
      )}
      {skills.error && <p className="error">{skills.error.message}</p>}
      {skills.isLoading && <SkeletonList />}
      {data &&
        GROUPS.map(({ ability, title, intro }) => {
          const group = data.skills.filter((skill) => skill.ability === ability);
          if (group.length === 0) return null;
          return (
            <section key={ability} className="skill-group">
              <h2 className="section-title">{title}</h2>
              <p className="quiet">{intro}</p>
              <ul className="skill-list">
                {group.map((skill) => (
                  <SkillRow key={skill.name} skill={skill} open={open === skill.name} onToggle={() => setOpen(open === skill.name ? null : skill.name)} />
                ))}
              </ul>
            </section>
          );
        })}
    </ScrollPage>
  );
}

function SkillRow({ skill, open, onToggle }: { skill: SkillMeta; open: boolean; onToggle: () => void }) {
  return (
    <li className="skill-row">
      <button type="button" className="skill-head" aria-expanded={open} onClick={onToggle}>
        <span className="skill-name">
          {skill.name}
          <Chip tone="outline">v{skill.version}</Chip>
          <Chip tone="muted">{skill.tokens} tokens</Chip>
          {skill.warnings.length > 0 && <Chip tone="attention">{skill.warnings.length === 1 ? "1 warning" : `${skill.warnings.length} warnings`}</Chip>}
        </span>
        <span className="skill-text">{skill.description}</span>
        {open && skill.when_to_use && <span className="skill-when">Use when: {skill.when_to_use}</span>}
      </button>
      {open && <SkillBody skill={skill} />}
    </li>
  );
}

function SkillBody({ skill }: { skill: SkillMeta }) {
  const [file, setFile] = useState<string | undefined>(undefined);
  const body = useQuery({ queryKey: ["skill", skill.name, file ?? null], queryFn: () => api.skill(skill.name, file) });
  // The first line is the header the agent sees; the rest is the file.
  const text = body.data?.text.split("\n").slice(1).join("\n") ?? "";
  return (
    <div className="skill-body">
      {skill.warnings.map((warning) => (
        <p key={warning} className="mono muted">
          {warning}
        </p>
      ))}
      {skill.files.length > 0 && (
        <div className="skill-files">
          <Button size="sm" variant={file ? "ghost" : "secondary"} onClick={() => setFile(undefined)}>
            Playbook
          </Button>
          {skill.files.map((name) => (
            <Button key={name} size="sm" variant={file === name ? "secondary" : "ghost"} onClick={() => setFile(name)}>
              {name}
            </Button>
          ))}
        </div>
      )}
      {body.error && <p className="error">{body.error.message}</p>}
      {body.isLoading ? <SkeletonList /> : <Markdown>{text}</Markdown>}
    </div>
  );
}
