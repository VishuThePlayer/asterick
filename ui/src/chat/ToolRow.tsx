import { Activity, BarChart3, BookmarkPlus, BookOpen, FileCode, FilePen, FileSearch, FileText, FolderGit2, FolderOpen, GitCommitHorizontal, Globe, ListChecks, Newspaper, TextSearch, Wrench, type LucideIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import { useParams } from "react-router";

import { request } from "../api";

import { CodeBlock } from "../kit/affect/CodeBlock";
import { ToolCallCard, ToolCallGroup, ToolCode } from "../kit/affect/ToolCall";
import { groupMode } from "./blocks";
import { DiffView } from "./parts/DiffView";
import { titleOf } from "./toolHint";
import type { ToolPart } from "./turns";

type Label = { running: string; done: string; icon: LucideIcon; failed?: string };

const LABELS: Record<string, Label> = {
  web_search: { running: "Searching the web", done: "Searched the web", icon: Globe, failed: "The search did not work, so this answer does not use it." },
  read_web_page: { running: "Reading a page", done: "Read a page", icon: FileText, failed: "The page could not be opened, so this answer does not use it." },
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
  read_file: { running: "Reading a file", done: "Read a file", icon: FileCode },
  list_dir: { running: "Listing a folder", done: "Listed a folder", icon: FolderOpen },
  glob: { running: "Finding files", done: "Found files", icon: FileSearch },
  grep: { running: "Searching the code", done: "Searched the code", icon: TextSearch },
  tasks_list: { running: "Checking the tasks", done: "Checked the tasks", icon: ListChecks },
  x_status: { running: "Checking the autopilot", done: "Checked the autopilot", icon: Activity },
  edit_file: { running: "Editing a file", done: "Edited a file", icon: FilePen },
  write_file: { running: "Writing a file", done: "Wrote a file", icon: FilePen },
};

/** The language CodeBlock colours a file in, from its extension. */
const LANGUAGES: Record<string, string> = { rs: "rust", ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", json: "json", sh: "bash", bash: "bash", py: "python", toml: "toml", md: "markdown", css: "css", html: "html", sql: "sql", yml: "yaml", yaml: "yaml" };

/** What a code tool found, as code under its first line: a file's numbered lines, matches, paths. Null for any other tool. */
function codeView(tool: ToolPart): { head: string; code: string; language?: string } | null {
  if (tool.state !== "done" || !tool.output) return null;
  if (!["read_file", "grep", "glob", "list_dir"].includes(tool.name)) return null;
  const newline = tool.output.indexOf("\n");
  if (newline < 0) return null;
  const head = tool.output.slice(0, newline);
  const code = tool.output.slice(newline + 1);
  if (tool.name !== "read_file") return { head, code };
  const extension = (head.split(":")[0] ?? "").split(".").pop()?.toLowerCase() ?? "";
  return { head, code, language: LANGUAGES[extension] };
}

/**
 * An edit's change as a unified diff, from the call's own arguments: the stored result keeps only
 * "edited x: +3 -1", so after a reload the diff is drawn from what was sent. Null for any other tool,
 * or a call that did not go through.
 */
function editDiff(tool: ToolPart): string | null {
  if (tool.state !== "done" || !tool.arguments || !/^(edited|created) /.test(tool.output ?? "")) return null;
  if (tool.name !== "edit_file" && tool.name !== "write_file") return null;
  try {
    const args: unknown = JSON.parse(tool.arguments);
    if (typeof args !== "object" || args === null) return null;
    const { old: before, new: after, content } = args as Record<string, unknown>;
    const lines = (text: string, mark: string) => text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").map((line) => mark + line);
    if (tool.name === "write_file") return typeof content === "string" ? ["@@ new content @@", ...lines(content, "+")].join("\n") : null;
    if (typeof before !== "string" || typeof after !== "string") return null;
    return ["@@ the change @@", ...lines(before, "-"), ...(after === "" ? [] : lines(after, "+"))].join("\n");
  } catch {
    return null;
  }
}

function labelFor(name: string): Label {
  return LABELS[name] ?? { running: `Running ${humanise(name)}`, done: `Ran ${humanise(name)}`, icon: Wrench };
}

/** "x_post_stats" reads "x post stats", for a tool this file has no label for. */
function humanise(name: string): string {
  return name.replace(/[_-]+/g, " ").trim().toLowerCase() || "a step";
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
  const { name, hint } = titleOf(tool, label);
  const failed = tool.state === "failed";
  // A call with no stored result did not fail with a message: the reply stopped before it came back.
  const unanswered = failed && tool.output === null;
  const sources = tool.sources.length;
  const args = argumentsOf(tool.arguments);
  const output = failed ? undefined : (tool.output ?? undefined);
  // The tool's own words on a failure ("browser tool failed: []") are kept for Details, never the headline.
  const raw = failed && !unanswered ? (tool.output ?? "").replace(/^error:\s*/, "").trim() || undefined : undefined;
  const maxCode = sources > 0 ? 132 : 220;
  const code = codeView(tool);
  const diff = editDiff(tool);

  return (
    <ToolCallCard
      key={tool.id}
      name={name}
      icon={<Icon aria-hidden="true" />}
      summary={
        hint || sources > 0 ? (
          <>
            {hint}
            {sources > 0 && <span className="tool-count">{hint ? " · " : ""}{sources === 1 ? "1 source" : `${sources} sources`}</span>}
          </>
        ) : undefined
      }
      status={tool.state === "running" ? (tool.waitingSince ? "waiting" : "running") : failed ? "error" : "success"}
      error={unanswered ? "Nothing came back: the reply stopped before this step finished." : (label.failed ?? "This step did not work, so this answer does not use it.")}
      errorLabel={unanswered ? "No result" : "Failed"}
      startedAt={tool.startedAt ? new Date(tool.startedAt).getTime() : undefined}
      duration={tool.ms ?? undefined}
      waitingSince={tool.waitingSince ? new Date(tool.waitingSince).getTime() : undefined}
      caption={EDITS.has(tool.name) && (tool.permit || diff) ? <EditCaption tool={tool} applied={diff !== null && tool.permit?.choice !== "deny"} /> : undefined}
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
      {code && (
        <div className="ui-tclc__section">
          <div className="ui-tclc__section-head">
            <span className="ui-tclc__label">{code.head}</span>
          </div>
          <CodeBlock code={code.code} language={code.language} />
        </div>
      )}
      {diff && (
        <div className="ui-tclc__section">
          <div className="ui-tclc__section-head">
            <span className="ui-tclc__label">{tool.output}</span>
          </div>
          <DiffView diff={diff} />
        </div>
      )}
      {(raw || args || (output && !code)) && (
        // What the tool was sent and what it said, for whoever wants it; folded away by default.
        <details className="tool-details">
          <summary>Details</summary>
          {raw && <pre className="tool-details-error">{raw}</pre>}
          {args && <ToolCode label="Sent" note={tool.name} value={args} cap={maxCode} />}
          {output && !code && <ToolCode label="Result" value={output} cap={maxCode} />}
        </details>
      )}
    </ToolCallCard>
  );
}

const EDITS = new Set(["edit_file", "write_file"]);

/**
 * An edit's second caption: how its question was settled ("Edited automatically"), and Undo while it is applied. Drawn
 * from the stored call too (the undo route needs only its id), so Undo outlives the run.
 */
function EditCaption({ tool, applied }: { tool: ToolPart; applied: boolean }) {
  const { id } = useParams();
  const session = id && /^\d+$/.test(id) ? Number(id) : null;
  const [undone, setUndone] = useState<string | null>(null);
  const undo = async () => {
    if (session === null) return;
    try {
      const done = await request<{ label: string }>(`/api/sessions/${session}/undo/${encodeURIComponent(tool.id)}`, { method: "POST" });
      setUndone(done?.label ?? "Undone");
    } catch (failure) {
      setUndone(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <>
      {tool.permit && <span>{tool.permit.label}</span>}
      {applied && session !== null && (undone ? <span role="status">{undone}</span> : <button type="button" data-undo-edit={tool.id} onClick={() => void undo()}>Undo</button>)}
    </>
  );
}

/**
 * The calls made between two stretches of text. While its turn is live or the newest, each call is its own card,
 * keyed by its id, so a second call never turns the first into a group (and its open state and Undo are kept). Only a
 * turn already old when it mounts folds several into one head.
 */
export function ToolCalls({ tools, open = false }: { tools: ToolPart[]; open?: boolean }) {
  // Read once, at mount: nothing he watched being drawn changes shape.
  const [mode] = useState(() => groupMode(tools.length, open));
  const [first] = tools;
  if (!first) return null;
  if (mode === "flat" || tools.length === 1) return <>{tools.map(toolCard)}</>;
  const same = tools.every((tool) => tool.name === first.name);
  return (
    <ToolCallGroup label={same ? `${labelFor(first.name).done} ${tools.length} times` : undefined}>
      {tools.map(toolCard)}
    </ToolCallGroup>
  );
}
