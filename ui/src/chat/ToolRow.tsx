import { BarChart3, BookmarkPlus, ChevronRight, CircleAlert, FilePen, Globe, LoaderCircle, Newspaper, Wrench, type LucideIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import { Elapsed } from "../jobs/Elapsed";
import type { ToolPart } from "./turns";

type Label = { running: string; done: string; icon: LucideIcon };

const LABELS: Record<string, Label> = {
  web_search: { running: "Searching the web", done: "Searched the web", icon: Globe },
  x_read_timeline: { running: "Reading X", done: "Read X", icon: Newspaper },
  save_draft: { running: "Saving a draft", done: "Saved a draft", icon: FilePen },
  x_news_top: { running: "Checking the news", done: "Checked the news", icon: Newspaper },
  x_draft_story: { running: "Writing drafts", done: "Wrote drafts", icon: FilePen },
  x_drafts: { running: "Looking at your drafts", done: "Looked at your drafts", icon: FilePen },
  x_post_stats: { running: "Checking your posts", done: "Checked your posts", icon: BarChart3 },
  x_remember_rule: { running: "Saving a rule", done: "Saved a rule", icon: BookmarkPlus },
};

function labelFor(name: string): Label {
  return LABELS[name] ?? { running: `Running ${name}`, done: `Ran ${name}`, icon: Wrench };
}

/** The first string argument says what the call was about, e.g. the search query. */
function hintFrom(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const first = Object.values(parsed).find((value): value is string => typeof value === "string");
    return first ?? null;
  } catch {
    return null;
  }
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One quiet line per tool call. Collapsed by default; expands to sources or raw output. */
export function ToolRow({ tool }: { tool: ToolPart }) {
  const [open, setOpen] = useState(false);
  const label = labelFor(tool.name);
  const hint = hintFrom(tool.arguments);
  const hasDetail = tool.sources.length > 0 || Boolean(tool.output);

  return (
    <div className="tool-row">
      <button
        type="button"
        className="tool-summary"
        aria-expanded={open}
        disabled={!hasDetail}
        onClick={() => setOpen((value) => !value)}
      >
        <StateIcon tool={tool} icon={label.icon} />
        <span className="tool-label">{tool.state === "running" ? label.running : label.done}</span>
        {hint && <span className="tool-hint">{hint}</span>}
        {tool.state === "running" && tool.startedAt && <Elapsed from={tool.startedAt} />}
        {tool.sources.length > 0 && <span className="tool-count">{tool.sources.length} sources</span>}
        {hasDetail && <ChevronRight className="tool-chevron" aria-hidden="true" data-open={open} />}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            className="tool-detail"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.165, 0.84, 0.44, 1] }}
          >
            {tool.sources.length > 0 ? (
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
            ) : (
              <pre>{tool.output}</pre>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function StateIcon({ tool, icon: Icon }: { tool: ToolPart; icon: LucideIcon }) {
  if (tool.state === "running") return <LoaderCircle className="spin" aria-label="Running" />;
  if (tool.state === "failed") return <CircleAlert className="tool-failed" aria-label="Failed" />;
  return <Icon aria-hidden="true" />;
}
