import { ArrowUpRight, ChevronRight, Pencil, RefreshCw, Send, Undo2 } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import type { FreshPost } from "../../api";
import { ago, count } from "../../format";
import { DraftCard, ReceiptIcon } from "../../kit/affect/DraftCard";
import { isOpen } from "../../shell/tasks";
import { useWriterDown } from "../../shell/useModelDown";
import { Button } from "../../ui/Button";
import { Fold } from "../../ui/Fold";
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
 * the decision (Dismiss or Send). The words are edited where they stand: click them or press E. Other drafts,
 * Edit and Write again sit under the words; the reach figures and how it was made are behind Details. With the
 * card focused: Ctrl+Enter sends, E edits, R writes again. Once sent, the card folds into a one-line receipt.
 */
export function ReadyReply({ post, now, onDismiss }: Props) {
  const { send, write } = useReplyItem(post);
  const writerDown = useWriterDown("replies");
  const modelDown = writerDown !== null;
  const details = useId();
  const [picked, setPicked] = useState(0);
  const option = post.options[Math.min(picked, post.options.length - 1)]!;
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const text = edits[option.id] ?? option.text;
  const length = [...text].length;
  const late = isLate(post, now);
  const label = tier(post.followers);
  const writing = write.isPending || (post.suggest !== null && isOpen(post.suggest));
  const busy = send.isPending || writing;
  const canSend = !busy && length <= MAX_CHARS && text.trim().length > 0;
  const edited = edits[option.id] !== undefined && edits[option.id] !== option.text;
  const sendNow = () => {
    if (!canSend) return;
    setEditing(false);
    send.mutate({ text: text.trim(), suggestion_id: text === option.text ? option.id : undefined }, { onSuccess: () => setSent(true) });
  };
  const revert = () =>
    setEdits((all) => {
      const { [option.id]: _, ...rest } = all;
      return rest;
    });

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      sendNow();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === "e") {
      event.preventDefault();
      setEditing(true);
    } else if (key === "r" && !busy && !modelDown) {
      event.preventDefault();
      write.mutate();
    } else if (event.key === "Escape" && dismissing) {
      setDismissing(false);
    }
  };

  return (
    <DraftCard
      label={`Reply to @${post.handle}, ready to send`}
      onKeyDown={onKeyDown}
      who={
        post.follows_me ? (
          <>
            @{post.handle} <span className="fresh-mutual" title="Follows you back: a reply here counts most on X">follows you</span>
          </>
        ) : (
          `@${post.handle}`
        )
      }
      when={ago(post.posted_at, now)}
      due={
        <span className={late || isClosing(post, now) ? "attention-text" : undefined} title={late ? "Over an hour old: a reply here is seen less" : `${clock(timeToLate(post, now))} before the post is an hour old`}>
          {timeLeft(post, now)}
        </span>
      }
      subject={<p>{post.text || "(media only)"}</p>}
      text={text}
      onText={(next) => setEdits((all) => ({ ...all, [option.id]: next }))}
      editing={editing}
      onEditing={setEditing}
      editLabel="Edit the reply"
      invalid={length > MAX_CHARS}
      variants={post.options.map((other) => ({ id: String(other.id), label: KIND_LABEL[other.kind] ?? other.kind }))}
      variant={String(option.id)}
      onVariant={(id) => {
        setEditing(false);
        setPicked(Math.max(0, post.options.findIndex((other) => String(other.id) === id)));
      }}
      tools={
        <>
          <button type="button" className="draft-card__tool" aria-pressed={editing} aria-label="Edit" title="Edit (E)" disabled={busy} onMouseDown={(event) => event.preventDefault()} onClick={() => setEditing(!editing)}>
            <Pencil aria-hidden="true" />
          </button>
          <button type="button" className="draft-card__tool" aria-label="Write again" title={writerDown ? `${writerDown}: nothing can be written` : "Write again (R)"} disabled={busy} aria-disabled={modelDown || undefined} onClick={() => !modelDown && write.mutate()}>
            <RefreshCw aria-hidden="true" className={writing ? "spin" : undefined} />
          </button>
          {edited && (
            <button type="button" className="draft-card__tool" aria-label="Back to the draft as written" title="Back to the draft as written" onClick={revert}>
              <Undo2 aria-hidden="true" />
            </button>
          )}
        </>
      }
      hint={length >= COUNT_FROM ? `${length} of ${MAX_CHARS}` : editing ? "Ctrl+Enter sends, Esc is done" : edited ? "Edited by you" : undefined}
      hintOver={length > MAX_CHARS}
      phase={sent ? "done" : send.isPending ? "sending" : "draft"}
      receipt={
        <>
          <ReceiptIcon tone="ok" />
          <span className="draft-card__receipt-text">
            Sent under <b>@{post.handle}</b>. Asterick will find it on your profile.
          </span>
        </>
      }
      state={
        dismissing ? (
          <span className="quiet">Why dismiss it?</span>
        ) : (
          <button type="button" className="fold-toggle" aria-expanded={open} aria-controls={details} onClick={() => setOpen((was) => !was)}>
            <ChevronRight aria-hidden="true" /> Details
          </button>
        )
      }
      buttons={
        dismissing ? (
          <div className="approval-reasons" role="group" aria-label="Why dismiss it">
            {DISMISS_REASONS.map((reason, index) => (
              <Button key={reason} size="sm" autoFocus={index === 0} onClick={() => onDismiss(post, reason)}>
                {reason}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => onDismiss(post)}>
              No reason
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDismissing(false)}>
              Keep it
            </Button>
          </div>
        ) : (
          <>
            <Button size="sm" variant="ghost" disabled={send.isPending} onClick={() => setDismissing(true)}>
              Dismiss
            </Button>
            <Button size="sm" variant="primary" icon={Send} loading={send.isPending} disabled={!canSend} title="Ctrl+Enter" onClick={sendNow}>
              Send
            </Button>
          </>
        )
      }
      below={
        <>
          {post.suggest && isOpen(post.suggest) && <TaskLine progress={post.suggest.progress} state={post.suggest.state} />}
          {post.suggest?.state === "failed" && <p className="error">{post.suggest.error ?? "Writing again did not work."}</p>}
          <Fold open={open && !sent} id={details}>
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
    />
  );
}
