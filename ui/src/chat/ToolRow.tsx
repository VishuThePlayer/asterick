import { BarChart3, BookmarkPlus, BookOpen, FilePen, FileText, FolderGit2, GitCommitHorizontal, Globe, Newspaper, Wrench, type LucideIcon } from "lucide-react";
import type { ReactElement } from "react";

import { ToolCallCard, ToolCallGroup } from "../kit/affect/ToolCall";
import type { ToolPart } from "./turns";

type Label = { running: string; done: string; icon: LucideIcon };

const LABELS: Record<string, Label> = {
  web_search: { running: "Searching the web", done: "Searched the web", icon: Globe },
  read_web_page: { running: "Reading a page", done: "Read a page", icon: FileText },
  x_read_timeline: { running: "Reading X", done: "Read X", icon: Newspaper },
  save_draft: { running: "Saving a draft", done: "Saved a draft", icon: FilePen },
  x_news_top: { running: "Checking the news", done: "Checked the news", icon: Newspaper },
  x_draft_story: { running: "Writing drafts", done: "Wrote drafts", icon: FilePen },
  x_drafts: { running: "Looking at your drafts", done: "Looked at your drafts", icon: FilePen },
  x_post_stats: { running: "Checking your posts", done: "Checked your posts", icon: BarChart3 },
  x_remember_rule: { running: "Saving a rule", done: "Saved a rule", icon: BookmarkPlus },
  projects_list: { running: "Looking at your projects", done: "Looked at your projects", icon: FolderGit2 },
  project_activity: { running: "Reading a project's commits", done: "Read a project's commits", icon: GitCommitHorizontal },
  read_skill: { running: "Reading a skill", done: "Read a skill", icon: BookOpen },
};

function labelFor(name: string): Label {
  return LABELS[name] ?? { running: `Running ${name}`, done: `Ran ${name}`, icon: Wrench };
}

/** The first argument that is a word or a number says what the call was about: the search query, the story. */
function hintFrom(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const entries = Object.entries(parsed);
    const text = entries.find((entry): entry is [string, string] => typeof entry[1] === "string");
    if (text) return text[1];
    const number = entries.find((entry): entry is [string, number] => typeof entry[1] === "number");
    return number ? `${number[0].replace(/_id$/, "").replaceAll("_", " ")} ${number[1]}` : null;
  } catch {
    return null;
  }
}

/** The arguments as sent, or nothing when the call took none. */
function argumentsOf(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" || trimmed === "{}" || trimmed === "null" ? undefined : raw;
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One call as a line: what it did, what about, and how it went. Its arguments, sources and result are one click away. */
function toolCard(tool: ToolPart): ReactElement {
  const label = labelFor(tool.name);
  const Icon = label.icon;
  const hint = hintFrom(tool.arguments);
  const failed = tool.state === "failed";
  // A call with no stored result did not fail with a message: the reply stopped before it came back.
  const unanswered = failed && tool.output === null;
  const sources = tool.sources.length;

  return (
    <ToolCallCard
      key={tool.id}
      name={tool.state === "running" ? label.running : label.done}
      callName={tool.name}
      icon={<Icon aria-hidden="true" />}
      summary={
        hint || sources > 0 ? (
          <>
            {hint}
            {sources > 0 && <span className="tool-count">{hint ? " · " : ""}{sources === 1 ? "1 source" : `${sources} sources`}</span>}
          </>
        ) : undefined
      }
      status={tool.state === "running" ? "running" : failed ? "error" : "success"}
      args={argumentsOf(tool.arguments)}
      result={failed ? undefined : (tool.output ?? undefined)}
      error={unanswered ? "Nothing came back. The reply was stopped or cut off before this call finished." : (tool.output ?? "").replace(/^error:\s*/, "")}
      errorLabel={unanswered ? "No result" : "Failed"}
      startedAt={tool.startedAt ? new Date(tool.startedAt).getTime() : undefined}
      duration={tool.ms ?? undefined}
      defaultOpen={failed && !unanswered}
      maxCodeHeight={sources > 0 ? 132 : 220}
    >
      {sources > 0 && (
        <div className="ui-tclc__section">
          <div className="ui-tclc__section-head">
            <span className="ui-tclc__label">Sources</span>
          </div>
          <ul className="source-list">
            {tool.sources.map((source) => (
              <li key={source.url}>
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.title || hostname(source.url)}
                </a>
                <span>{hostname(source.url)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ToolCallCard>
  );
}

/** The calls made between two stretches of text. One call is its own line; several fold into one. */
export function ToolCalls({ tools }: { tools: ToolPart[] }) {
  const [first] = tools;
  if (!first) return null;
  if (tools.length === 1) return toolCard(first);
  const same = tools.every((tool) => tool.name === first.name);
  return <ToolCallGroup label={same ? `${labelFor(first.name).done} ${tools.length} times` : undefined}>{tools.map(toolCard)}</ToolCallGroup>;
}
