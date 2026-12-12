import { ArrowUpRight, Undo2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import type { Draft } from "../api";
import { DecisionItem, DecisionList } from "../kit/affect/DecisionInbox";
import { Button, buttonClass } from "../ui/Button";
import { Input } from "../ui/Field";
import { StatusDot, type Status } from "../ui/Status";
import { composerUrl } from "./composer";
import { useNow } from "./hooks";
import type { OnX } from "./stories";
import { usePostActions } from "./usePostActions";

/** How long a confirmed post stays on the strip before it goes away. */
const POSTED_SHOWN_MS = 10_000;
/** Posts the user has already seen confirmed; kept here so leaving and returning does not show them again. */
const acknowledged = new Set<number>();

export const REASONS: Record<string, string> = {
  signed_out: "Asterick can't read X. Sign in to X in your browser, then check again.",
  bridge_down: "The browser bridge is off.",
  no_fast_path: "X's page could not be read without opening a tab, so Asterick only looked twice.",
};

const firstLine = (draft: Draft) => draft.text.split("\n")[0] ?? "";

function inSeconds(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const seconds = Math.ceil((Date.parse(iso) - now) / 1000);
  if (seconds <= 0) return "checking now";
  return seconds < 90 ? `next check in ${seconds} s` : `next check in ${Math.round(seconds / 60)} min`;
}

type RowProps = { tone?: "attention" | "info"; status: Status; title: ReactNode; text: string; note?: ReactNode; actions: ReactNode; children?: ReactNode; leaving?: boolean; onGone?: () => void };

function Row({ tone, status, title, text, note, actions, children, leaving, onGone }: RowProps) {
  return (
    <DecisionItem className="onx-row" mark={<StatusDot status={status} />} title={<span className={tone === "attention" ? "attention-text" : undefined}>{title}</span>} detail={text} note={note} actions={actions} leaving={leaving} onGone={onGone}>
      {children}
    </DecisionItem>
  );
}

function OtherVersions({ others }: { others: Draft[] }) {
  if (others.length === 0) return null;
  return (
    <details className="onx-others">
      <summary>{others.length === 1 ? "1 other version" : `${others.length} other versions`}</summary>
      <ul>
        {others.map((draft) => (
          <li key={draft.id}>{firstLine(draft)}</li>
        ))}
      </ul>
    </details>
  );
}

function MarkPosted({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const { markPosted } = usePostActions();
  const [link, setLink] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    markPosted.mutate({ id: draft.id, link: link.trim() || undefined }, { onSuccess: onClose });
  };
  return (
    <form className="onx-mark" onSubmit={submit}>
      <Input aria-label="Paste the post link" placeholder="Paste the post link (optional)" value={link} autoFocus onChange={(event) => setLink(event.target.value)} />
      <Button size="sm" variant="primary" type="submit" loading={markPosted.isPending}>Done</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      {!link.trim() && <span className="quiet">Without the link the draft is closed, but its views are not tracked.</span>}
    </form>
  );
}

function Posting({ row }: { row: OnX }) {
  const { draft, others } = row;
  const now = useNow();
  const { check, markPosted, notPosted } = usePostActions();
  const candidate = draft.publish?.candidate;

  if (candidate) {
    return (
      <Row
        tone="attention"
        status="needs-you"
        title="Is this your post?"
        text={candidate.text.split("\n")[0] ?? ""}
        note={<a href={candidate.url} target="_blank" rel="noreferrer">Open it on X</a>}
        actions={
          <>
            <Button size="sm" variant="primary" loading={markPosted.isPending} onClick={() => markPosted.mutate({ id: draft.id, link: candidate.id })}>Yes, that's it</Button>
            <Button size="sm" loading={notPosted.isPending} onClick={() => notPosted.mutate({ id: draft.id, declined: candidate.id })}>No</Button>
          </>
        }
      />
    );
  }
  return (
    <Row
      tone="info"
      status="running"
      title="Checking X…"
      text={firstLine(draft)}
      note={inSeconds(draft.publish?.next_check_at ?? null, now)}
      actions={
        <>
          <Button size="sm" loading={check.isPending} onClick={() => check.mutate(draft.id)}>Check now</Button>
          <a className={buttonClass({ size: "sm", variant: "ghost" })} href={composerUrl(draft)} target="_blank" rel="noreferrer">Open composer</a>
        </>
      }
    >
      <OtherVersions others={others} />
    </Row>
  );
}

function Unseen({ row }: { row: OnX }) {
  const { draft, others } = row;
  const { check, notPosted } = usePostActions();
  const [marking, setMarking] = useState(false);
  const reason = draft.publish?.last_error ? REASONS[draft.publish.last_error] : undefined;
  return (
    <Row
      tone="attention"
      status="needs-you"
      title="Not seen on X yet"
      text={firstLine(draft)}
      note={reason}
      actions={
        <>
          <Button size="sm" variant="primary" loading={check.isPending} onClick={() => check.mutate(draft.id)}>Check again</Button>
          <Button size="sm" onClick={() => setMarking(true)}>Mark as posted</Button>
          <a className={buttonClass({ size: "sm", variant: "ghost" })} href={composerUrl(draft)} target="_blank" rel="noreferrer">Open composer</a>
          <Button size="sm" variant="ghost" loading={notPosted.isPending} onClick={() => notPosted.mutate({ id: draft.id })}>I didn't post it</Button>
        </>
      }
    >
      {marking && <MarkPosted draft={draft} onClose={() => setMarking(false)} />}
      <OtherVersions others={others} />
    </Row>
  );
}

function Posted({ row, onDone }: { row: OnX; onDone: () => void }) {
  const { draft } = row;
  const { restore } = usePostActions();
  const archived = draft.publish?.archived ?? 0;
  const url = draft.publish?.post_url;
  // It has had its time: the row folds away, and only then is it forgotten.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLeaving(true), POSTED_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <Row
      status="done"
      leaving={leaving}
      onGone={onDone}
      title={archived > 0 ? `Posted · ${archived === 1 ? "1 other version" : `${archived} other versions`} archived` : "Posted"}
      text={firstLine(draft)}
      actions={
        <>
          {url && (
            <a className={buttonClass({ size: "sm", variant: "ghost" })} href={url} target="_blank" rel="noreferrer">
              View on X <ArrowUpRight aria-hidden="true" />
            </a>
          )}
          {archived > 0 && (
            <Button size="sm" variant="ghost" icon={Undo2} loading={restore.isPending} onClick={() => restore.mutate(draft.id)}>Restore versions</Button>
          )}
        </>
      }
    />
  );
}

/** Posts in flight and just confirmed, out of the story flow: one row each, with what can be done about it. */
export function OnXStrip({ rows }: { rows: OnX[] }) {
  const [, setSeen] = useState(0);
  const shown = rows.filter((row) => row.draft.stage !== "posted" || !acknowledged.has(row.draft.id));
  if (shown.length === 0) return null;
  return (
    <section className="onx" aria-label="On X">
      <h2 className="sr-only">On X</h2>
      <DecisionList label="Posts in flight and just confirmed">
        {shown.map((row) => {
          const { draft } = row;
          if (draft.stage === "unseen") return <Unseen key={draft.id} row={row} />;
          if (draft.stage === "posting") return <Posting key={draft.id} row={row} />;
          return (
            <Posted
              key={draft.id}
              row={row}
              onDone={() => {
                acknowledged.add(draft.id);
                setSeen((count) => count + 1);
              }}
            />
          );
        })}
      </DecisionList>
    </section>
  );
}
