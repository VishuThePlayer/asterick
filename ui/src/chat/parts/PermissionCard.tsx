import { useEffect, useState } from "react";
import { useParams } from "react-router";

import { request, type PermissionChoice } from "../../api";
import type { Part, PermissionPart } from "../turns";
import { DiffView, diffCounts } from "./DiffView";
import type { PartReducer } from "./index";
import "./permission.css";

/** The tool call a question belongs to, so an applied edit can be undone. */
type Asked = PermissionPart & { callId?: string };

const EDITS = new Set(["edit_file", "write_file"]);

const NAMES: Record<PermissionChoice, string> = {
  once: "Allow once",
  hour: "Allow for 1 hour",
  two_hours: "Allow for 2 hours",
  always: "Always allow",
  deny: "Deny",
};

/** `permission_asked` adds a card; `permission_settled` folds it. A settled line with no card is an edit that went ahead on its own. */
export const permissionReducer: PartReducer = (parts, event) => {
  if (event.type === "permission_asked") {
    const running = [...parts].reverse().find((part) => part.kind === "tool" && part.state === "running");
    const card: Asked = {
      kind: "permission",
      id: event.id,
      tool: event.tool,
      summary: event.summary,
      detail: event.detail,
      choices: event.choices,
      warning: event.warning,
      settled: null,
      callId: running?.kind === "tool" ? running.id : undefined,
    };
    return [...parts, card as Part];
  }
  if (event.type === "permission_settled") {
    const settled = { choice: event.choice, label: event.label };
    if (parts.some((part) => part.kind === "permission" && part.id === event.id)) {
      return parts.map((part) => (part.kind === "permission" && part.id === event.id ? { ...part, settled } : part));
    }
    const running = [...parts].reverse().find((part) => part.kind === "tool" && part.state === "running");
    const line: Asked = {
      kind: "permission",
      id: event.id,
      tool: running?.kind === "tool" ? running.name : "",
      summary: event.label,
      detail: "",
      choices: [],
      warning: null,
      settled,
      callId: running?.kind === "tool" ? running.id : undefined,
    };
    return [...parts, line as Part];
  }
  return parts;
};

type Scope = "file" | "folder" | "workdir";

/** A question from a tool: the diff or the path, and a button for each answer the server offered. */
export function PermissionCard({ part }: { part: Part }) {
  const { id: sessionId } = useParams();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [scope, setScope] = useState<Scope>("folder");
  const [undone, setUndone] = useState<string | null>(null);
  const waiting = part.kind === "permission" && part.settled === null;

  // While a card waits, the tab says so.
  useEffect(() => {
    if (!waiting) return;
    const was = document.title;
    document.title = "Asterick is waiting for you";
    return () => {
      document.title = was;
    };
  }, [waiting]);

  if (part.kind !== "permission") return null;
  const card = part as Asked;
  const isEdit = EDITS.has(card.tool);
  const session = sessionId && /^\d+$/.test(sessionId) ? Number(sessionId) : null;

  async function answer(choice: PermissionChoice) {
    if (session === null) return;
    setSent(true);
    setError(null);
    try {
      await request(`/api/sessions/${session}/permissions/${encodeURIComponent(card.id)}`, {
        method: "POST",
        body: JSON.stringify({ choice, scope }),
      });
    } catch (failure) {
      // The server stays the truth: the card folds only when it says the question settled.
      setError(failure instanceof Error ? failure.message : String(failure));
      setSent(false);
    }
  }

  async function undo() {
    if (session === null || !card.callId) return;
    try {
      const done = await request<{ label: string }>(`/api/sessions/${session}/undo/${encodeURIComponent(card.callId)}`, { method: "POST" });
      setUndone(done?.label ?? "Undone");
    } catch (failure) {
      setUndone(failure instanceof Error ? failure.message : String(failure));
    }
  }

  if (card.settled) {
    const applied = isEdit && card.settled.choice !== "deny";
    return (
      <div className="permission-settled" role="status">
        {card.detail ? (
          <details>
            <summary>{card.settled.label}</summary>
            {isEdit ? <DiffView diff={card.detail} /> : <p className="permission-detail">{card.detail}</p>}
          </details>
        ) : (
          <span>{card.settled.label}</span>
        )}
        {applied && card.callId && (undone ? <span>{undone}</span> : <button type="button" onClick={undo}>Undo</button>)}
      </div>
    );
  }

  const timed = card.choices.filter((choice) => choice !== "once" && choice !== "deny");
  const offersOnce = card.choices.includes("once");
  const scopes = timed.length > 0;
  const { added, removed } = isEdit ? diffCounts(card.detail) : { added: 0, removed: 0 };

  return (
    <section className="permission-card waiting" aria-label="Asterick asks first">
      <div className="permission-head">
        {card.summary}
        {isEdit && ` (+${added} -${removed})`}
      </div>
      {card.warning && <p className="permission-warning">Asks every time: {card.warning}</p>}
      {isEdit ? <DiffView diff={card.detail} /> : <p className="permission-detail">{card.detail}</p>}
      <div className="permission-actions">
        {offersOnce && (
          <button type="button" className="primary" disabled={sent} onClick={() => answer("once")}>
            {isEdit ? "Apply" : NAMES.once}
          </button>
        )}
        <button type="button" disabled={sent} onClick={() => answer("deny")}>
          {isEdit ? "Reject" : NAMES.deny}
        </button>
        {scopes && !more && (
          <button type="button" disabled={sent} aria-expanded={false} onClick={() => setMore(true)}>
            More
          </button>
        )}
        {scopes && more && (
          <>
            <select aria-label="For what" value={scope} disabled={sent} onChange={(change) => setScope(change.target.value as Scope)}>
              <option value="file">this file</option>
              <option value="folder">this folder</option>
              <option value="workdir">{isEdit ? "edits in this chat" : "the working folder"}</option>
            </select>
            {timed.map((choice) => (
              <button key={choice} type="button" disabled={sent} onClick={() => answer(choice)}>
                {NAMES[choice]}
              </button>
            ))}
          </>
        )}
      </div>
      {error && <p className="permission-error">{error}</p>}
    </section>
  );
}
