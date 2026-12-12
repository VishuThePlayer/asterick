import { ArrowUpRight, Check, ChevronRight, Pencil, RefreshCw, Send, X } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import type { FreshPost } from "../../api";
import { ago, count } from "../../format";
import { isOpen } from "../../shell/tasks";
import { ApprovalCard } from "../../ui/ApprovalCard";
import { Button } from "../../ui/Button";
import { Textarea } from "../../ui/Field";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { clock, isClosing, isLate, tier, timeLeft, timeToLate } from "../fresh";
import { KIND_LABEL, MAX_CHARS, TaskLine, useReplyItem, WorkSteps } from "../ReplyItem";
import { ReplyStatus } from "../ReplyStatus";
import { DISMISS_REASONS } from "../useTargetTriage";

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
/** The count of characters is shown from here on; below it, it says nothing he needs. */
const COUNT_FROM = 240;

type Props = { post: FreshPost; now: number; onDismiss: (post: FreshPost, reason?: string) => void };

/**
 * A reply that passed every check and waits for one press: who it answers and what they said, the words, and
 * Send. Edit, Write again and Dismiss wait for the pointer or the keyboard; the reach figures, the kind and how
 * it was made are behind Details. With the card focused: Ctrl+Enter sends, E edits, R writes again.
 */
export function ReadyReply({ post, now, onDismiss }: Props) {
  const { send, write } = useReplyItem(post);
  const details = useId();
  const [picked, setPicked] = useState(0);
  const option = post.options[Math.min(picked, post.options.length - 1)]!;
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [open, setOpen] = useState(false);
  const text = edits[option.id] ?? option.text;
  const length = [...text].length;
  const late = isLate(post, now);
  const label = tier(post.followers);
  const writing = write.isPending || (post.suggest !== null && isOpen(post.suggest));
  const busy = send.isPending || writing;
  const canSend = !busy && length <= MAX_CHARS && text.trim().length > 0;
  const edited = edits[option.id] !== undefined && edits[option.id] !== option.text;
  const sendNow = () => canSend && send.mutate({ text, suggestion_id: text === option.text ? option.id : undefined });
  const saveEdit = () => {
    if (editing === null) return;
    setEdits((all) => ({ ...all, [option.id]: editing.trim() }));
    setEditing(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (editing !== null) saveEdit();
      else sendNow();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === "e") {
      event.preventDefault();
      setEditing(text);
    } else if (key === "r" && !busy) {
      event.preventDefault();
      write.mutate();
    } else if (event.key === "Escape" && dismissing) {
      setDismissing(false);
    }
  };

  return (
    <ApprovalCard
      label={`Reply to @${post.handle}, ready to send`}
      onKeyDown={onKeyDown}
      eyebrow={
        <>
          <strong>@{post.handle}</strong>
          <span>{ago(post.posted_at, now)}</span>
        </>
      }
      badges={
        <span
          className={late || isClosing(post, now) ? "attention-text" : undefined}
          title={late ? "Over an hour old: a reply here is seen less" : `${clock(timeToLate(post, now))} before the post is an hour old`}
        >
          {timeLeft(post, now)}
        </span>
      }
      subject={<p>{post.text || "(media only)"}</p>}
      evidence={
        (post.options.length > 1 || length >= COUNT_FROM || edited) && (
          <>
            {post.options.length > 1 && (
              <span className="pick" role="radiogroup" aria-label="Which draft">
                {post.options.map((other, index) => (
                  <button key={other.id} type="button" role="radio" aria-checked={index === picked} onClick={() => setPicked(index)}>
                    {KIND_LABEL[other.kind] ?? other.kind}
                  </button>
                ))}
              </span>
            )}
            {edited && <span>Edited by you</span>}
            {length >= COUNT_FROM && (
              <span className={length > MAX_CHARS ? "over" : undefined}>
                {length} of {MAX_CHARS}
              </span>
            )}
          </>
        )
      }
      actions={
        dismissing ? (
          <div className="approval-reasons" role="group" aria-label="Why dismiss it">
            <span className="quiet">Why?</span>
            {DISMISS_REASONS.map((reason, index) => (
              <Button key={reason} size="sm" autoFocus={index === 0} onClick={() => onDismiss(post, reason)}>
                {reason}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => onDismiss(post)}>
              No reason
            </Button>
            <span className="approval-spacer" />
            <Button size="sm" variant="ghost" onClick={() => setDismissing(false)}>
              Keep it
            </Button>
          </div>
        ) : editing !== null ? (
          <>
            <span className="quiet">Ctrl+Enter saves, Esc cancels</span>
            <span className="approval-spacer" />
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" icon={Check} disabled={!editing.trim()} onClick={saveEdit}>
              Done
            </Button>
          </>
        ) : (
          <>
            <button type="button" className="fold-toggle" aria-expanded={open} aria-controls={details} onClick={() => setOpen((was) => !was)}>
              <ChevronRight aria-hidden="true" /> Details
            </button>
            <span className="approval-spacer" />
            <span className="approval-quiet">
              <IconButton size="sm" icon={X} label="Dismiss" onClick={() => setDismissing(true)} />
              <IconButton size="sm" icon={RefreshCw} label="Write again" shortcut="R" disabled={busy} onClick={() => write.mutate()} />
              <IconButton size="sm" icon={Pencil} label="Edit" shortcut="E" disabled={busy} onClick={() => setEditing(text)} />
            </span>
            <Button size="sm" variant="primary" icon={Send} loading={send.isPending} disabled={!canSend} title="Ctrl+Enter" onClick={sendNow}>
              Send
            </Button>
          </>
        )
      }
      footer={
        <>
          {post.suggest && isOpen(post.suggest) && <TaskLine progress={post.suggest.progress} state={post.suggest.state} />}
          {post.suggest?.state === "failed" && <p className="error">{post.suggest.error ?? "Writing again did not work."}</p>}
          <Fold open={open} id={details}>
            <div className="reply-details">
              <p className="quiet">
                {[
                  KIND_LABEL[option.kind] ?? option.kind,
                  label,
                  post.views !== null ? `${count(post.views)} views` : null,
                  post.replies_sent > 0 ? `your ${post.replies_sent} ${post.replies_sent === 1 ? "reply" : "replies"} here usually get ${count(post.median_views)}` : null,
                  `${length} of ${MAX_CHARS} characters`,
                  "passed every check",
                ]
                  .filter(Boolean)
                  .join(" · ")}{" "}
                ·{" "}
                <a className="link" href={`https://x.com/${post.handle}/status/${post.id}`} target="_blank" rel="noreferrer">
                  Open the post on X <ArrowUpRight aria-hidden="true" style={{ width: 12, height: 12, verticalAlign: -2 }} />
                </a>
              </p>
              <WorkSteps trace={`reply:${post.id}`} enabled={open} />
            </div>
          </Fold>
          <ReplyStatus post={post} />
        </>
      }
    >
      {editing !== null ? (
        <Textarea
          className="draft-edit"
          value={editing}
          autoFocus
          aria-label="Edit the reply"
          invalid={[...editing].length > MAX_CHARS}
          onChange={(event) => setEditing(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setEditing(null);
          }}
        />
      ) : (
        text
      )}
    </ApprovalCard>
  );
}
