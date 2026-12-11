import { useState } from "react";

import type { Rule, RuleStatus } from "../api";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Field";
import { Switch } from "../ui/Switch";

type Props = {
  rule: Rule;
  candidate?: boolean;
  /** Just added or changed by a learning run. */
  fresh?: boolean;
  onChange: (change: { text?: string; status?: RuleStatus }) => void;
};

const ORIGIN: Record<Rule["origin"], string> = {
  user: "you",
  edit: "from your decisions",
  own_posts: "from your own posts",
  stats: "from stats",
};

/** Where a scoped rule applies, in words. */
function scopeText(rule: Rule): string | null {
  const parts = [rule.scope_kind, rule.scope_format, rule.scope_topic?.replace("_", " ")].filter(Boolean);
  return parts.length > 0 ? `only for ${parts.join(" · ")} drafts` : null;
}

/** The decision a rule came from, in a line. */
function becauseText(rule: Rule): string | null {
  const why = rule.because;
  if (!why) return null;
  const draft = why.draft.replace(/\s+/g, " ").slice(0, 80);
  const reason = why.reason ? ` (${why.reason})` : "";
  switch (why.kind) {
    case "rejected":
      return `Because you rejected "${draft}"${reason}`;
    case "wrote_own":
      return `Because you wrote your own instead of "${draft}"`;
    default:
      return `Because you changed "${draft}"`;
  }
}

/** One rule: click the text to edit it, flip the switch to turn it on or off. */
export function RuleRow({ rule, candidate = false, fresh = false, onChange }: Props) {
  const [draft, setDraft] = useState<string | null>(null);

  const save = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text && text !== rule.text) onChange({ text });
  };

  return (
    <li className={`rule ${rule.status === "archived" ? "off" : ""} ${fresh ? "fresh" : ""}`}>
      <div className="rule-main">
        {draft === null ? (
          <button type="button" className="rule-text" title="Edit" onClick={() => setDraft(rule.text)}>
            {rule.text}
          </button>
        ) : (
          <Textarea
            className="rule-edit"
            value={draft}
            autoFocus
            rows={2}
            aria-label="Rule text"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                save();
              } else if (event.key === "Escape") {
                setDraft(null);
              }
            }}
          />
        )}
        <span className="mono">
          {ORIGIN[rule.origin]} · seen {rule.evidence} {rule.evidence === 1 ? "time" : "times"}
          {scopeText(rule) && ` · ${scopeText(rule)}`}
        </span>
        {becauseText(rule) && <span className="quiet">{becauseText(rule)}</span>}
      </div>
      {candidate ? (
        <div className="rule-actions">
          <Button size="sm" variant="primary" onClick={() => onChange({ status: "active" })}>Keep</Button>
          <Button size="sm" onClick={() => onChange({ status: "archived" })}>Dismiss</Button>
        </div>
      ) : (
        <Switch
          checked={rule.status === "active"}
          label={`${rule.status === "active" ? "Turn off" : "Turn on"}: ${rule.text}`}
          onChange={(on) => onChange({ status: on ? "active" : "archived" })}
        />
      )}
    </li>
  );
}
