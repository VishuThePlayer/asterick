import { ArrowUpRight, Check, Pencil, RefreshCw, Send, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import type { FreshPost } from "../../api";
import { ago, count } from "../../format";
import { isOpen } from "../../shell/tasks";
import { ApprovalCard } from "../../ui/ApprovalCard";
import { Button } from "../../ui/Button";
import { Chip } from "../../ui/Chip";
import { Textarea } from "../../ui/Field";
import { clock, isLate, isUrgent, tier, timeToLate } from "../fresh";
import { KIND_LABEL, MAX_CHARS, TaskLine, useReplyItem, Work } from "../ReplyItem";
import { ReplyStatus } from "../ReplyStatus";
import { DISMISS_REASONS } from "../useTargetTriage";

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

type Props = { post: FreshPost; now: number; onDismiss: (post: FreshPost, reason?: string) => void };

/**
 * A reply that passed every check and waits for one press: the post it answers, the words, then Send, Edit,
 * Write again or Dismiss with a reason. With the card focused: Ctrl+Enter sends, E edits, R writes again.
 */
export function ReadyReply({ post, now, onDismiss }: Props) {
  const { send, write } = useReplyItem(post);
  const [picked, setPicked] = useState(0);
  const option = post.options[Math.min(picked, post.options.length - 1)]!;
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const text = edits[option.id] ?? option.text;
  const length = [...text].length;
  const late = isLate(post, now);
  const label = tier(post.followers);
  const writing = write.isPending || (post.suggest !== null && isOpen(post.suggest));
  const busy = send.isPending || writing;
  const canSend = !busy && length <= MAX_CHARS && text.trim().length > 0;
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
      tone={late ? "attention" : "ready"}
      label={`Reply to @${post.handle}, ready to send`}
      onKeyDown={onKeyDown}
      eyebrow={
        <>
          <span>
            Reply to <strong>@{post.handle}</strong>
          </span>
          <span className={!late && isUrgent(post, now) ? "over" : undefined} title={late ? "Over an hour old: a reply here is seen less" : "Time left before the post is an hour old"}>
            {late ? "late" : `${clock(timeToLate(post, now))} left`}
          </span>
        </>
      }
      badges={
        <>
          {label && <Chip tone={label === "Reach" ? "info" : "accent-soft"}>{label}</Chip>}
          <Chip>{KIND_LABEL[option.kind] ?? option.kind}</Chip>
        </>
      }
      subject={
        <>
          <span className="mono">
            @{post.handle} · {ago(post.posted_at, now)}
            {post.views !== null && ` · ${count(post.views)} views`}
            {post.replies_sent > 0 && ` · your ${post.replies_sent} ${post.replies_sent === 1 ? "reply" : "replies"} here usually get ${count(post.median_views)}`}{" "}
            <a className="link" href={`https://x.com/${post.handle}/status/${post.id}`} target="_blank" rel="noreferrer" aria-label="Open the post on X">
              <ArrowUpRight aria-hidden="true" style={{ width: 12, height: 12, verticalAlign: -2 }} />
            </a>
          </span>
          <p>{post.text || "(media only)"}</p>
        </>
      }
      evidence={
        <>
          <span>
            <Check aria-hidden="true" /> Passed every check
          </span>
          <span className={length > MAX_CHARS ? "mono over" : "mono"}>
            {length}/{MAX_CHARS}
          </span>
          {edits[option.id] !== undefined && edits[option.id] !== option.text && <Chip tone="outline">edited by you</Chip>}
          {post.options.length > 1 && (
            <span role="radiogroup" aria-label="Which draft">
              {post.options.map((other, index) => (
                <button key={other.id} type="button" role="radio" aria-checked={index === picked} className="round-chip" aria-expanded={index === picked} onClick={() => setPicked(index)}>
                  {index + 1}: {KIND_LABEL[other.kind] ?? other.kind}
                </button>
              ))}
            </span>
          )}
        </>
      }
      actions={
        dismissing ? (
          <div className="approval-reasons" role="group" aria-label="Why dismiss it">
            <span className="mono">Why?</span>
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
            <span className="mono">Ctrl+Enter saves, Esc cancels</span>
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
            <Button size="sm" variant="ghost" icon={X} onClick={() => setDismissing(true)}>
              Dismiss
            </Button>
            <span className="approval-spacer" />
            <Button size="sm" variant="ghost" icon={RefreshCw} loading={writing} disabled={send.isPending} onClick={() => write.mutate()}>
              Write again
            </Button>
            <Button size="sm" icon={Pencil} disabled={busy} onClick={() => setEditing(text)}>
              Edit
            </Button>
            <Button size="sm" variant="primary" icon={Send} loading={send.isPending} disabled={!canSend} onClick={sendNow}>
              Send
            </Button>
          </>
        )
      }
      footer={
        <>
          {post.suggest && isOpen(post.suggest) && <TaskLine progress={post.suggest.progress} state={post.suggest.state} />}
          {post.suggest?.state === "failed" && <p className="error">{post.suggest.error ?? "Writing again did not work."}</p>}
          <Work trace={`reply:${post.id}`} />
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
