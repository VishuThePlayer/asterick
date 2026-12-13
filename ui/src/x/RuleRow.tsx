import { Trash2 } from "lucide-react";
import { useState } from "react";

import type { Rule, RuleStatus } from "../api";
import { InlineEdit } from "../kit/arc/InlineEdit";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";

type Props = {
  rule: Rule;
  candidate?: boolean;
  /** Stores the change. The text field shows the save and takes the old words back if it is refused. */
  onChange: (change: { text?: string; status?: RuleStatus }) => Promise<unknown>;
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
      return `because you turned down "${draft}"${reason}`;
    case "wrote_own":
      return `because you wrote your own instead of "${draft}"`;
    case "posted":
      return `because of how "${draft}" did`;
    default:
      return `because you changed "${draft}"`;
  }
}

/**
 * One rule: its words (press them to edit in place), one line of where it came from, and at the right its switch,
 * under the group's one "On" heading. The bin waits for the pointer or the keyboard and asks once more.
 */
export function RuleRow({ rule, candidate = false, onChange, onDelete }: Props) {
  const [confirming, setConfirming] = useState(false);
  const narrower = [rule.scope_format, rule.scope_topic?.replace("_", " ")].filter(Boolean).join(" · ");
  const facts = [ORIGIN[rule.origin], rule.evidence > 0 && `backed ${rule.evidence} ${rule.evidence === 1 ? "time" : "times"}`, rule.mode && MODE[rule.mode], narrower && `only ${narrower}`, becauseText(rule)].filter(Boolean).join(" · ");

  return (
    <li className="rule" data-off={rule.status === "archived" || undefined}>
      <div className="rule-main">
        <InlineEdit value={rule.text} label="Rule" multiline spellCheck validate={(next) => (next ? null : "A rule needs words. Delete it with the bin.")} onSave={(text) => onChange({ text })} />
        <span className="rule-facts" title={facts}>
          {facts}
        </span>
      </div>
      <div className="rule-actions" data-open={confirming || undefined}>
        {confirming ? (
          <Button size="sm" variant="danger" autoFocus onBlur={() => setConfirming(false)} onClick={onDelete}>
            Delete?
          </Button>
        ) : (
          <IconButton icon={Trash2} size="sm" label={`Delete: ${rule.text}`} onClick={() => setConfirming(true)} />
        )}
      </div>
      {candidate ? (
        <div className="rule-decide">
          <Button size="sm" onClick={() => void onChange({ status: "active" })}>
            Keep
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void onChange({ status: "archived" })}>
            Dismiss
          </Button>
        </div>
      ) : (
        <Switch checked={rule.status === "active"} label={`${rule.status === "active" ? "Turn off" : "Turn on"}: ${rule.text}`} onChange={(on) => void onChange({ status: on ? "active" : "archived" })} />
      )}
    </li>
  );
}
