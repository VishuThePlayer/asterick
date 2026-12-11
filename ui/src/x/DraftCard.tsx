import { animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import type { Draft, PublishMode } from "../api";
import { timeLeft } from "../format";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Score } from "../ui/Score";
import { DraftActions } from "./DraftActions";
import { DraftEditor } from "./DraftEditor";
import { useDraftText } from "./draftEdits";
import { isXStatus, MediaIcon, MediaSuggestion, SourceLine } from "./DraftExtras";
import { useNow } from "./hooks";
import { usePublish } from "./usePublish";

/** X's limit for accounts without Premium; the server enforces the same number. */
const MAX_CHARS = 280;
const SWIPE_DISTANCE = 120;
const SWIPE_VELOCITY = 600;
const EXIT_X = 480;
/** A draft says when it will expire only once it is close. */
const EXPIRY_WARNING_MS = 6 * 3_600_000;
const REVISED = "Revised:";
/** The reviewer's risk at which a draft is flagged; the server uses the same number. */
const RISK_FLAG = 6;

type Props = {
  draft: Draft;
  /** The focused card shows everything; the others stay compact. */
  expanded: boolean;
  dimmed?: boolean;
  autoFocus?: boolean;
  /** Off where the story is already named above the cards. */
  showSource?: boolean;
  onActivate: () => void;
  onDiscard: (draft: Draft) => void;
  /** Tells the list when the choice of how to send is opened or closed here, for its shortcut hints. */
  onPicking?: (picking: boolean) => void;
};

/** A draft you can swipe or key through: right to approve, left to discard, E to edit, then Enter to post. */
export function DraftCard({ draft, expanded, dimmed, autoFocus, showSource = true, onActivate, onDiscard, onPicking }: Props) {
  const reduceMotion = useReducedMotion();
  const card = useRef<HTMLElement>(null);
  const now = useNow(60_000);
  const [text, setText] = useDraftText(draft);
  /** The text being edited, or null when the editor is closed. */
  const [editing, setEditing] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const publish = usePublish(draft, text);
  const choosing = picking || draft.stage === "approved";
  const length = [...text].length;
  const overLimit = length > MAX_CHARS;
  const canQuote = isXStatus(draft.story_url);
  const scores = draft.scores;

  const suggestion = draft.review_note?.trim() ?? "";
  const replacement = suggestion.startsWith(REVISED) ? suggestion.slice(REVISED.length).trim() : null;
  const untilExpiry = draft.expires_at ? Date.parse(draft.expires_at) - now : Number.POSITIVE_INFINITY;
  const expiry = untilExpiry > EXPIRY_WARNING_MS ? null : untilExpiry > 0 && draft.expires_at ? `expires in ${timeLeft(draft.expires_at, now)}` : "expiring";

  // React only focuses inputs and buttons for `autoFocus`, so the card is focused by hand.
  useEffect(() => {
    if (autoFocus) card.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const x = useMotionValue(0);
  const rotate = useTransform(x, [-EXIT_X, EXIT_X], [-5, 5]);
  const approveHint = useTransform(x, [24, SWIPE_DISTANCE], [0, 1]);
  const discardHint = useTransform(x, [-SWIPE_DISTANCE, -24], [1, 0]);

  const discard = async () => {
    if (!reduceMotion) await animate(x, -EXIT_X, { duration: 0.18 }).finished;
    onDiscard(draft);
  };
  const choose = (next: boolean) => {
    setPicking(next);
    onPicking?.(next);
  };
  const startApprove = () => {
    if (editing === null && !overLimit) choose(true);
  };
  const send = (mode: PublishMode) => {
    if (!overLimit && !publish.isPending) publish.mutate(mode);
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const decided = Math.abs(info.offset.x) > SWIPE_DISTANCE || Math.abs(info.velocity.x) > SWIPE_VELOCITY;
    if (decided && info.offset.x < 0) return void discard();
    void animate(x, 0, { type: "spring", stiffness: 400, damping: 36 });
    if (decided && !choosing) startApprove();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const inChoice = event.target instanceof HTMLElement && event.target.closest(".draft-actions.choosing") !== null;
    const onCard = event.target === event.currentTarget;
    if (!onCard && !inChoice) return;
    const key = event.key.toLowerCase();
    if (event.key === "ArrowRight") {
      if (choosing) send("post");
      else startApprove();
    } else if (event.key === "Enter" && onCard && choosing) send("post");
    else if (event.key === "ArrowLeft" && !event.shiftKey) void discard();
    else if (key === "e") setEditing(text);
    else if (key === "r" && canQuote) send("reply");
    else if (key === "q" && canQuote) send("quote");
    else if (event.key === "Escape" && picking) {
      choose(false);
      card.current?.focus();
    } else return;
    event.preventDefault();
  };

  const classes = ["draft-card", expanded && "expanded", dimmed && "dimmed"].filter(Boolean).join(" ");

  return (
    <div className="draft-wrap">
      <motion.span className="swipe-hint approve" style={{ opacity: approveHint }} aria-hidden="true">
        Approve
      </motion.span>
      <motion.span className="swipe-hint discard" style={{ opacity: discardHint }} aria-hidden="true">
        Discard
      </motion.span>
      <motion.article
        ref={card}
        className={classes}
        style={{ x, rotate: reduceMotion ? 0 : rotate }}
        drag={editing === null ? "x" : false}
        dragSnapToOrigin={false}
        dragElastic={0.6}
        dragConstraints={{ left: 0, right: 0 }}
        onDragEnd={onDragEnd}
        tabIndex={0}
        aria-label={`Draft: ${draft.text.slice(0, 60)}`}
        onFocus={onActivate}
        onKeyDown={onKeyDown}
      >
        {expanded && showSource && <SourceLine draft={draft} />}
        {editing !== null ? (
          <DraftEditor
            initial={editing}
            onSave={(next) => {
              setText(next);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <>
            <p className="draft-text">{text}</p>
            {expanded && suggestion && (
              <p className="review-note">
                <span className="mono">Reviewer suggests</span> {replacement ?? suggestion}
                {replacement && (
                  <Button size="sm" variant="ghost" onClick={() => setEditing(replacement)}>
                    Use this
                  </Button>
                )}
              </p>
            )}
            {expanded && draft.media_query && <MediaSuggestion kind={draft.media_kind} query={draft.media_query} />}
            <footer className="draft-footer">
              <span className="draft-meta">
                {draft.hook_type && <Chip title={`Format: ${draft.hook_type}`}>{draft.hook_type}</Chip>}
                {draft.score != null && <Score value={draft.score} scale="draft" />}
                {scores && (
                  <Chip title="Would a developer send this to one person, and is there something to answer or argue with. Either is enough.">
                    send {scores.shareability} · answer {scores.replyability}
                  </Chip>
                )}
                {scores && scores.risk >= RISK_FLAG && (
                  <Chip tone="attention" title={`The reviewer thinks a stranger might mute this (risk ${scores.risk} of 10). It was kept; the call is yours.`}>
                    may read as bait
                  </Chip>
                )}
                <span className={overLimit ? "mono over" : "mono"}>{length}/{MAX_CHARS}</span>
                {draft.media_query && <MediaIcon kind={draft.media_kind} />}
                {text !== draft.text && <Chip tone="accent-soft" title="Your changes are kept here until you send or discard this draft">Edited</Chip>}
                {expiry && <span className="draft-expiry">{expiry}</span>}
              </span>
              <DraftActions
                choosing={choosing}
                cancellable={picking}
                busy={publish.isPending}
                overLimit={overLimit}
                canQuote={canQuote}
                prominent={expanded}
                onEdit={() => setEditing(text)}
                onApprove={startApprove}
                onDiscard={() => void discard()}
                onCancel={() => choose(false)}
                onPublish={send}
              />
            </footer>
          </>
        )}
        {publish.error && <p className="error">{publish.error.message}</p>}
      </motion.article>
    </div>
  );
}
