import { Globe } from "lucide-react";

import { ToolCallCard } from "../../kit/affect/ToolCall";
import type { Part } from "../turns";

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Gemini's own search, in the same slip as the web_search tool's, so both read as one thing. */
export function SourcesSlip({ part }: { part: Part }) {
  if (part.kind !== "sources") return null;
  const count = part.sources.length;
  return (
    <ToolCallCard name="Gemini searched the web" icon={<Globe aria-hidden="true" />} summary={<span className="tool-count">{count === 1 ? "1 source" : `${count} sources`}</span>} status="success">
      <div className="ui-tclc__section">
        <div className="ui-tclc__section-head">
          <span className="ui-tclc__label">Sources</span>
        </div>
        <ul className="source-list">
          {part.sources.map((source) => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noreferrer">
                {source.title || hostname(source.url)}
              </a>
              <span>{hostname(source.url)}</span>
            </li>
          ))}
        </ul>
      </div>
    </ToolCallCard>
  );
}
