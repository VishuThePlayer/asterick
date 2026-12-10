import { animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { useState, type KeyboardEvent } from "react";

import type { Draft } from "../api";
import { Chip } from "../ui/Chip";
import { Score } from "../ui/Score";
import { StatusChip } from "../ui/Status";
import { DraftActions } from "./DraftActions";
import { DraftEditor } from "./DraftEditor";
import { isXStatus, MediaIcon, MediaSuggestion, SourceLine } from "./DraftExtras";
import { usePublish } from "./usePublish";

/** X's limit for accounts without Premium; the server enforces the same number. */
const MAX_CHARS = 280;
const SWIPE_DISTANCE = 120;
const SWIPE_VELOCITY = 600;
const EXIT_X = 480;

type Props = {
  draft: Draft;
  /** The focused card shows everything; the others stay compact. */
  expanded: boolean;
  dimmed?: boolean;
  autoFocus?: boolean;
  onActivate: () => void;
  onDiscard: (draft: Draft) => void;
};

/** A draft you can swipe or key through: right to post, left to discard, E to edit. */
export function DraftCard({ draft, expanded, dimmed, autoFocus, onActivate, onDiscard }: Props) {
  const reduceMotion = useReducedMotion();
  const [text, setText] = useState(draft.text);
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const publish = usePublish(draft, text);
  const choosing = picking || draft.status === "approved";
  const length = [...text].length;
  const overLimit = length > MAX_CHARS;

  const x = useMotionValue(0);
  const rotate = useTransform(x, [-EXIT_X, EXIT_X], [-5, 5]);
  const approveHint = useTransform(x, [24, SWIPE_DISTANCE], [0, 1]);
  const discardHint = useTransform(x, [-SWIPE_DISTANCE, -24], [1, 0]);

  const discard = async () => {
    if (!reduceMotion) await animate(x, -EXIT_X, { duration: 0.18 }).finished;
    onDiscard(draft);
  };
  const startApprove = () => {
    if (!editing && !overLimit) setPicking(true);
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const decided = Math.abs(info.offset.x) > SWIPE_DISTANCE || Math.abs(info.velocity.x) > SWIPE_VELOCITY;
    if (decided && info.offset.x < 0) return void discard();
    void animate(x, 0, { type: "spring", stiffness: 400, damping: 36 });
    if (decided) startApprove();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowRight") startApprove();
    else if (event.key === "ArrowLeft" && !event.shiftKey) void discard();
    else if (event.key.toLowerCase() === "e" && !choosing) setEditing(true);
    else if (event.key === "Escape" && picking) setPicking(false);
    else return;
    event.preventDefault();
  };

  const classes = ["draft-card", expanded && "expanded", dimmed && "dimmed"].filter(Boolean).join(" ");

  return (
    <div className="draft-wrap">
      <motion.span className="swipe-hint approve" style={{ opacity: approveHint }} aria-hidden="true">
        Post
      </motion.span>
      <motion.span className="swipe-hint discard" style={{ opacity: discardHint }} aria-hidden="true">
        Discard
      </motion.span>
      <motion.article
        className={classes}
        style={{ x, rotate: reduceMotion ? 0 : rotate }}
        drag={choosing || editing ? false : "x"}
        dragSnapToOrigin={false}
        dragElastic={0.6}
        dragConstraints={{ left: 0, right: 0 }}
        onDragEnd={onDragEnd}
        tabIndex={0}
        autoFocus={autoFocus}
        aria-label={`Draft: ${draft.text.slice(0, 60)}`}
        onFocus={onActivate}
        onKeyDown={onKeyDown}
      >
        {expanded && <SourceLine draft={draft} />}
        {editing ? (
          <DraftEditor
            initial={text}
            onSave={(next) => {
              setText(next);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            <p className="draft-text">{text}</p>
            {expanded && draft.review_note && <p className="review-note">{draft.review_note}</p>}
            {expanded && draft.media_query && <MediaSuggestion kind={draft.media_kind} query={draft.media_query} />}
            <footer className="draft-footer">
              <span className="draft-meta">
                {draft.hook_type && <Chip>{draft.hook_type}</Chip>}
                {draft.score != null && <Score value={draft.score} scale="draft" />}
                <span className={overLimit ? "mono over" : "mono"}>{length}/{MAX_CHARS}</span>
                {draft.media_query && <MediaIcon kind={draft.media_kind} />}
                {draft.status === "approved" && <StatusChip status="done" label="Approved" />}
              </span>
              <DraftActions
                choosing={choosing}
                cancellable={picking}
                busy={publish.isPending}
                overLimit={overLimit}
                canQuote={isXStatus(draft.story_url)}
                prominent={expanded}
                onEdit={() => setEditing(true)}
                onApprove={startApprove}
                onDiscard={() => void discard()}
                onCancel={() => setPicking(false)}
                onPublish={(mode) => publish.mutate(mode)}
              />
            </footer>
          </>
        )}
        {publish.error && <p className="error">{publish.error.message}</p>}
      </motion.article>
    </div>
  );
}
