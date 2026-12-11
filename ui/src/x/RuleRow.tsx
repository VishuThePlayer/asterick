import { Trash2 } from "lucide-react";
import { useState } from "react";

import type { Rule, RuleStatus } from "../api";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";

type Props = {
  rule: Rule;
  candidate?: boolean;
  onChange: (change: { text?: string; status?: RuleStatus }) => void;
  onDelete: () => void;
};

const ORIGIN: Record<Rule["origin"], string> = {
  user: "you wrote it",
  edit: "from your decisions",
  own_posts: "from your own posts",
  stats: "from your numbers",
};

/** What a house check does to a draft that breaks it. */
const MODE: Record<NonNullable<Rule["mode"]>, string> = { off: "allowed", warn: "noted on the draft", block: "blocks the draft" };

/** The decision a rule came from, in a line. */
export function becauseText(rule: Rule): string | null {
  const why = rule.because;
  if (!why) return null;
  const draft = why.draft.replace(/\s+/g, " ").slice(0, 80);
  const reason = why.reason ? ` (${why.reason})` : "";
  switch (why.kind) {
    case "rejected":
      return `because you rejected "${draft}"${reason}`;
    case "wrote_own":
      return `because you wrote your own instead of "${draft}"`;
    case "posted":
      return `because of how "${draft}" did`;
    default:
      return `because you changed "${draft}"`;
  }
}

/** One rule: click the text to edit it, the switch turns it on or off, the bin deletes it after a second click. */
export function RuleRow({ rule, candidate = false, onChange, onDelete }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const because = becauseText(rule);
  const narrower = [rule.scope_format, rule.scope_topic?.replace("_", " ")].filter(Boolean).join(" · ");

  const save = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text && text !== rule.text) onChange({ text });
  };

  return (
    <li className={rule.status === "archived" ? "rule off" : "rule"}>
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
          {ORIGIN[rule.origin]}
          {rule.evidence > 0 && ` · backed ${rule.evidence} ${rule.evidence === 1 ? "time" : "times"}`}
          {rule.mode && ` · ${MODE[rule.mode]}`}
          {narrower && ` · only ${narrower}`}
        </span>
        {because && <span className="quiet">{because.charAt(0).toUpperCase() + because.slice(1)}</span>}
      </div>
      <div className="rule-actions">
        {candidate ? (
          <>
            <Button size="sm" variant="primary" onClick={() => onChange({ status: "active" })}>Keep</Button>
            <Button size="sm" onClick={() => onChange({ status: "archived" })}>Dismiss</Button>
          </>
        ) : (
          <Switch
            checked={rule.status === "active"}
            label={`${rule.status === "active" ? "Turn off" : "Turn on"}: ${rule.text}`}
            onChange={(on) => onChange({ status: on ? "active" : "archived" })}
          />
        )}
        {confirming ? (
          <Button size="sm" variant="danger" autoFocus onBlur={() => setConfirming(false)} onClick={onDelete}>
            Delete?
          </Button>
        ) : (
          <IconButton icon={Trash2} size="sm" label={`Delete: ${rule.text}`} onClick={() => setConfirming(true)} />
        )}
      </div>
    </li>
  );
}
