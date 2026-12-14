import { useEffect, useState } from "react";
import { useParams } from "react-router";

import { request, type BatchFile, type PermissionChoice } from "../../api";
import { Elapsed } from "../../jobs/Elapsed";
import { usePermissionAnswer, type PermissionScope } from "./usePermissionAnswer";
import type { Part } from "../turns";
import { DiffView, diffCounts } from "./DiffView";
import type { Asked } from "./permissionReducer.ts";
import "./permission.css";
import "./artifact-preview.css";

export const EDITS = new Set(["edit_file", "write_file", "write_bytes"]);

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Every file of a batch in one card: the existing ones marked, with the diff of each that changes. */
function BatchFiles({ files }: { files: BatchFile[] }) {
  return (
    <ul className="permission-files" aria-label={`${files.length} files`}>
      {files.map((file) => (
        <li key={file.path} className="permission-file">
          <span className="permission-file-path">{file.path}</span>
          <span className={file.exists ? "permission-file-tag exists" : "permission-file-tag"}>{file.exists ? "replaces a file" : "new"}</span>
          <span className="permission-file-count">{file.binary ? size(file.bytes ?? 0) : `+${file.added} -${file.removed}`}</span>
          {file.exists && !file.binary && file.diff && (
            <details>
              <summary>The change</summary>
              <DiffView diff={file.diff} />
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

export const NAMES: Record<PermissionChoice, string> = {
  once: "Allow once",
  hour: "Allow for 1 hour",
  two_hours: "Allow for 2 hours",
  always: "Always allow",
  deny: "Deny",
};

type Scope = PermissionScope;

/** A question from a tool: the diff or the path, and a button for each answer the server offered. */
export function PermissionCard({ part }: { part: Part }) {
  const { id: sessionId } = useParams();
  const session = sessionId && /^\d+$/.test(sessionId) ? Number(sessionId) : null;
  const { answer: send, sent, error } = usePermissionAnswer(session, part.kind === "permission" ? part.id : "");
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
  const batch = card.files && card.files.length > 0 ? card.files : null;
  const isEdit = EDITS.has(card.tool) || batch !== null;
  const answer = (choice: PermissionChoice) => send(choice, scope);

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
        {card.detail || batch ? (
          <details>
            <summary>{card.settled.label}</summary>
            {batch ? <BatchFiles files={batch} /> : isEdit ? <DiffView diff={card.detail} /> : <p className="permission-detail">{card.detail}</p>}
          </details>
        ) : (
          <span>{card.settled.label}</span>
        )}
        {applied && card.callId && !batch && (undone ? <span>{undone}</span> : <button type="button" onClick={undo}>Undo</button>)}
      </div>
    );
  }

  const timed = card.choices.filter((choice) => choice !== "once" && choice !== "deny");
  const offersOnce = card.choices.includes("once");
  const scopes = timed.length > 0;
  const { added, removed } = batch
    ? batch.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 })
    : isEdit
      ? diffCounts(card.detail)
      : { added: 0, removed: 0 };

  return (
    <section className="permission-card waiting" aria-label="Asterick asks first" data-attention={card.id}>
      <div className="permission-head">
        <span>
          {card.summary}
          {isEdit && ` (+${added} -${removed})`}
        </span>
        {card.askedAt && (
          <span className="permission-clock">
            waiting <Elapsed from={card.askedAt} />
          </span>
        )}
      </div>
      {card.warning && <p className="permission-warning">{batch ? card.warning : `Asks every time: ${card.warning}`}</p>}
      {batch ? <BatchFiles files={batch} /> : isEdit ? <DiffView diff={card.detail} /> : <p className="permission-detail">{card.detail}</p>}
      <div className="permission-actions">
        {offersOnce && (
          <button type="button" className="primary" disabled={sent} onClick={() => answer("once")}>
            {batch ? `Save ${batch.length === 1 ? "the file" : `all ${batch.length}`}` : isEdit ? "Apply" : NAMES.once}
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
