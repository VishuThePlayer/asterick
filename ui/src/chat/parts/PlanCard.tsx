import { createContext, useContext, useState } from "react";

import { DraftCard } from "../../kit/affect/DraftCard";
import type { Part } from "../turns";
import { approval, planText, readPlan } from "./plan";

/** What the page lends the plan card: which plan still waits, and Approve's two calls. */
export type PlanActions = {
  /** The id of the plan still waiting on him; null when none is. */
  open: string | null;
  /** Sets the chat to Ask, then sends `text` as his message. */
  approve: (text: string) => Promise<void>;
};

export const PlanContext = createContext<PlanActions>({ open: null, approve: async () => {} });

/**
 * A plan from Plan mode: Approve switches the chat to Ask and says go ahead; Edit makes the steps
 * editable text, sent with Approve; Reject folds the card and sends nothing. No grant is made.
 */
export function PlanCard({ part }: { part: Part }) {
  const { open, approve } = useContext(PlanContext);
  const plan = part.kind === "plan" ? readPlan(part.arguments) : null;
  const [edited, setEdited] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [decided, setDecided] = useState<"approved" | "rejected" | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (part.kind !== "plan" || !plan) return null;
  const waiting = open === part.id && decided === null;
  const go = () => {
    setSending(true);
    setError(null);
    approve(approval(edited))
      .then(() => setDecided("approved"))
      .catch((failed: unknown) => setError(failed instanceof Error ? failed.message : String(failed)))
      .finally(() => setSending(false));
  };
  const extra = [
    plan.files.length > 0 && `Files: ${plan.files.join(", ")}`,
    plan.commands.length > 0 && `Commands: ${plan.commands.join(" · ")}`,
  ].filter(Boolean);
  return (
    <DraftCard
      label={`Plan: ${plan.title}`}
      who={plan.title}
      when="Plan"
      text={edited ?? planText(plan)}
      onText={setEdited}
      editing={waiting && editing}
      onEditing={(next) => setEditing(waiting && next)}
      editLabel="Edit the plan's steps"
      phase={waiting ? (sending ? "sending" : "draft") : "done"}
      receipt={decided === "rejected" ? "Plan rejected" : decided === "approved" ? "Plan approved: the chat is in Ask" : `Plan: ${plan.title}`}
      hint={extra.length > 0 ? extra.join(" · ") : undefined}
      state={error ? <span className="permission-error">{error}</span> : "Nothing has changed yet"}
      buttons={
        <>
          <button type="button" disabled={sending} onClick={() => setDecided("rejected")}>
            Reject
          </button>
          <button type="button" disabled={sending} onClick={() => setEditing(true)}>
            Edit
          </button>
          <button type="button" className="primary" disabled={sending} onClick={go}>
            Approve
          </button>
        </>
      }
    />
  );
}
