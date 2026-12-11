import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pin, PinOff, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api, type Author, type AuthorStatus, type ReplyLoop } from "../api";
import { ago, count } from "../format";
import { Button } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { Input } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";
import { useAuthors } from "./hooks";

const STATUS: Record<AuthorStatus, { label: string; tone: ChipTone }> = {
  active: { label: "Reading", tone: "accent-soft" },
  candidate: { label: "Waiting for a slot", tone: "muted" },
  suggested: { label: "Suggested", tone: "muted" },
  out_of_band: { label: "Under 500 followers", tone: "attention" },
  unreadable: { label: "Unreadable", tone: "danger" },
};

/** The accounts the reply loop reads, what your replies to each did, and the loop's own switch. */
export function Authors() {
  const queryClient = useQueryClient();
  const authors = useAuthors();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["authors"] });
  const [handle, setHandle] = useState("");
  const add = useMutation({
    mutationFn: api.addAuthor,
    onSuccess: () => {
      setHandle("");
      return refresh();
    },
  });
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: refresh,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (handle.trim()) add.mutate(handle.trim());
  };
  const data = authors.data;

  return (
    <section className="authors">
      <h2 className="section-title">Accounts it watches</h2>
      {data && <LoopStatus loop={data.reply_loop} onChange={(action) => change.mutate(action)} />}
      {data && data.authors.length > 0 && (
        <ul className="author-list">
          {data.authors.map((author) => (
            <AuthorRow key={author.handle} author={author} onChange={(action) => change.mutate(action)} />
          ))}
        </ul>
      )}
      <form className="reply-form" onSubmit={submit}>
        <Input value={handle} aria-label="X handle" placeholder="@handle or profile link" onChange={(event) => setHandle(event.target.value)} />
        <Button type="submit" icon={Plus} loading={add.isPending} disabled={!handle.trim()}>
          Add
        </Button>
      </form>
      {(add.error ?? change.error ?? authors.error) && <p className="error">{(add.error ?? change.error ?? authors.error)?.message}</p>}

      {data && data.suggested.length > 0 && (
        <>
          <h3 className="author-subtitle">Suggested</h3>
          <p className="quiet">Nothing is read from these until you add them.</p>
          <ul className="author-list">
            {data.suggested.map((suggested) => (
              <li key={suggested.handle} className="author-row">
                <div className="author-main">
                  <a className="link" href={`https://x.com/${suggested.handle}`} target="_blank" rel="noreferrer">
                    @{suggested.handle}
                  </a>
                  <span className="mono">{suggested.reason}</span>
                </div>
                <Button size="sm" icon={Plus} onClick={() => add.mutate(suggested.handle)}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function LoopStatus({ loop, onChange }: { loop: ReplyLoop; onChange: (action: () => Promise<unknown>) => void }) {
  const paused = loop.pause.state !== "running";
  return (
    <div className="loop-status">
      <div className="loop-line">
        <Switch checked={loop.on} label="Read accounts for fresh posts" onChange={(on) => onChange(() => api.switchReplyLoop(on))} />
        <span>
          {loop.on ? `Each account every ${loop.cadence_minutes} min, ${loop.window} IST` : "Switched off: nothing is read for this list"}
        </span>
      </div>
      <span className="mono">
        X reads in the last 24 h: {loop.reads.total} of {loop.read_limit} · scheduled {loop.reads.scheduled} of {loop.scheduled_limit} ·{" "}
        {loop.reads.in_tab} in a tab · {loop.reads.walls === 0 ? "no walls" : `${loop.reads.walls} wall${loop.reads.walls === 1 ? "" : "s"}`}
      </span>
      {paused && (
        <div className="loop-paused">
          <span>
            {loop.pause.state === "until"
              ? `X showed a wall. Paused until ${new Date(loop.pause.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
              : "X showed walls twice in a day. Paused until you resume."}
          </span>
          <Button size="sm" onClick={() => onChange(api.resumeReplyLoop)}>
            Resume
          </Button>
        </div>
      )}
    </div>
  );
}

function AuthorRow({ author, onChange }: { author: Author; onChange: (action: () => Promise<unknown>) => void }) {
  const status = STATUS[author.status];
  const canPin = author.status === "active" || author.status === "candidate";
  return (
    <li className="author-row">
      <div className="author-main">
        <span className="author-name">
          <a className="link" href={`https://x.com/${author.handle}`} target="_blank" rel="noreferrer">
            @{author.handle}
          </a>
          <Chip tone={status.tone}>{status.label}</Chip>
          {author.pinned && <Chip tone="outline">Pinned</Chip>}
        </span>
        <span className="mono">
          {author.followers === null ? "followers not read yet" : `${count(author.followers)} followers`}
          {author.last_read_at && ` · read ${ago(author.last_read_at)}`}
          {author.replies_sent > 0
            ? ` · your replies: ${author.replies_sent}, median ${count(author.median_views)}, best ${count(author.max_views)} views`
            : " · no replies from you yet"}
        </span>
        {(author.note ?? author.last_error) && <span className="mono muted">{author.note ?? author.last_error}</span>}
      </div>
      <div className="author-actions">
        {canPin && (
          <IconButton
            icon={author.pinned ? PinOff : Pin}
            size="sm"
            label={author.pinned ? "Unpin" : "Pin: read this account first"}
            onClick={() => onChange(() => api.pinAuthor(author.handle, !author.pinned))}
          />
        )}
        <IconButton icon={X} size="sm" label="Remove" onClick={() => onChange(() => api.removeAuthor(author.handle))} />
      </div>
    </li>
  );
}
