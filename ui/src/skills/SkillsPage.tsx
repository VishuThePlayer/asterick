import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api, type SkillMeta } from "../api";
import { Markdown } from "../components/Markdown";
import { ScrollPage } from "../components/ScrollPage";
import { Accordion } from "../kit/arc/Accordion";
import { Alert } from "../kit/arc/Alert";
import { Meter } from "../kit/arc/Meter";
import { Button } from "../ui/Button";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Skeleton } from "../ui/Skeleton";
import "./skills.css";

const GROUPS: { ability: SkillMeta["ability"]; title: string; intro: string }[] = [
  { ability: "core", title: "Core", intro: "Every agent can read these." },
  { ability: "x", title: "X", intro: "Read by the X Manager, and by the writer and reply stages of the post engine." },
  { ability: "jobs", title: "Jobs", intro: "In jobs/skills. The job engine reads the same files." },
];

/** The playbooks the agent reads before a task. Files on disk, edited by hand for now. */
export function SkillsPage() {
  const skills = useQuery({ queryKey: ["skills"], queryFn: api.skills });
  const data = skills.data;
  // The kit meter subscribes to its amounts on its second render (its first returns before the bar has a width),
  // so the page renders once more when the numbers arrive. Without this the bar stays empty.
  const [, drawn] = useState(false);
  useEffect(() => drawn(data !== undefined), [data]);

  return (
    <ScrollPage>
      <h1 className="page-title">Skills</h1>
      <p className="quiet">
        A skill is a Markdown playbook. The agent sees a one-line index of them and reads the one that matches the task. Skills live in <code>skills/</code>, tracked by git.
      </p>
      {data && (
        <p className="skill-budget" title="The index is the one line per skill that goes into every chat request. At the limit, a new skill does not fit until another is removed or the limit is raised.">
          <Meter segments={[{ id: "lines", label: "lines", value: data.index_lines }]} limit={data.index_limit} label="index lines" />
          <span>{data.index_tokens} tokens in every chat request</span>
        </p>
      )}
      {skills.error && (
        <Alert
          tone="danger"
          title={skills.error.message}
          action={
            <Button size="sm" variant="ghost" onClick={() => skills.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {skills.isLoading && (
        <div className="skill-group" aria-busy="true" aria-label="Loading">
          <Skeleton width={72} height={22} />
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="skill-wait">
              <Skeleton width={132} height={14} />
              <Skeleton width="80%" height={14} />
            </div>
          ))}
        </div>
      )}
      {data?.skills.length === 0 && <p className="quiet">No skills yet. A folder with a SKILL.md under skills/ becomes one.</p>}
      {data &&
        GROUPS.map(({ ability, title, intro }) => {
          const group = data.skills.filter((skill) => skill.ability === ability);
          if (group.length === 0) return null;
          return (
            <section key={ability} className="skill-group">
              <h2 className="section-title">{title}</h2>
              {/* The intro's line is also the heading of the one column of numbers. */}
              <p className="skill-intro">
                <span>{intro}</span>
                <span>Tokens</span>
              </p>
              <Accordion
                className="skill-list"
                label={`${title} skills`}
                items={group.map((skill) => ({
                  id: skill.name,
                  title: <SkillLine skill={skill} />,
                  content: (open: boolean) => open && <SkillBody skill={skill} />,
                }))}
              />
            </section>
          );
        })}
    </ScrollPage>
  );
}

/** The closed row: the name, what it is for, what it costs to read. A warning is the only thing in colour. */
function SkillLine({ skill }: { skill: SkillMeta }) {
  return (
    <span className="skill-line">
      <span className="skill-name">{skill.name}</span>
      <span className="skill-text">
        {skill.description}
        {skill.warnings.length > 0 && <span className="skill-warned"> {skill.warnings.length === 1 ? "1 warning" : `${skill.warnings.length} warnings`}</span>}
      </span>
      <span className="skill-tokens" title="What reading this skill's body costs in context">
        {skill.tokens.toLocaleString()}
      </span>
    </span>
  );
}

function SkillBody({ skill }: { skill: SkillMeta }) {
  const [file, setFile] = useState("");
  const body = useQuery({ queryKey: ["skill", skill.name, file || null], queryFn: () => api.skill(skill.name, file || undefined) });
  // The first line is the header the agent sees; the rest is the file.
  const text = body.data?.text.split("\n").slice(1).join("\n") ?? "";
  return (
    <div className="skill-body">
      <dl className="skill-facts">
        {skill.when_to_use && (
          <>
            <dt>Use when</dt>
            <dd>{skill.when_to_use}</dd>
          </>
        )}
        <dt>Version</dt>
        <dd>{skill.version}</dd>
      </dl>
      {skill.warnings.map((warning) => (
        <Alert key={warning} tone="warning" title={warning} />
      ))}
      {skill.files.length > 0 && (
        <SegmentedControl label={`${skill.name}: file`} value={file} options={[{ value: "", label: "Playbook" }, ...skill.files.map((name) => ({ value: name, label: name }))]} onChange={setFile} />
      )}
      {body.error && (
        <Alert
          tone="danger"
          title={body.error.message}
          action={
            <Button size="sm" variant="ghost" onClick={() => body.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {body.isLoading ? (
        <div className="skill-wait-body" aria-busy="true" aria-label="Loading">
          {["92%", "100%", "78%", "96%", "60%"].map((width) => (
            <Skeleton key={width} width={width} height={14} />
          ))}
        </div>
      ) : (
        <Markdown>{text}</Markdown>
      )}
    </div>
  );
}
