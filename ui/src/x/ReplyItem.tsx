import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useState } from "react";

import { api, type FreshPost, type ReplyOption, type TaskState, type XAuthor } from "../api";
import { count } from "../format";
import { isOpen } from "../shell/tasks";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { cx } from "../ui/cx";
import { useToast } from "../ui/Toast";
import { DraftEditor } from "./DraftEditor";
import { clock, isLate, isUrgent, tier, timeToLate } from "./fresh";
import { useAutopilot, useEngineRun } from "./hooks";
import { modeOf } from "./pilot";
import { ReplyStatus } from "./ReplyStatus";
import { StepTimeline } from "./StepTimeline";
import { Avatar, XPostCard } from "./XPostCard";

export const KIND_LABEL: Record<string, string> = {
  reaction: "Reaction",
  take: "Take",
  add: "Adds a detail",
  question: "Question",
  // Options written before reply pipeline v2.
  experience: "From experience",
};

export const MAX_CHARS = 280;

/** The one quiet line under the buttons while a task works: its stage, or that it waits its turn. */
export function TaskLine({ progress, state }: { progress: string | null; state: TaskState }) {
  return (
    <p className="quiet" role="status">
      {progress ?? (state === "queued" ? "Waiting its turn…" : "Working…")}
    </p>
  );
}

/** Says what the writer could not see, so a reaction or a question is understood to be all it offers. */
export function Blindness({ notes }: { notes: string[] | undefined }) {
  if (!notes || notes.length === 0) return null;
  return (
    <p className="quiet" role="note">
      This post {notes.join(" and ")}, so the options only react or ask and make no claim about it.
    </p>
  );
}

/** The presses one reply target offers; each refreshes the list and says what went wrong. */
export function useReplyItem(post: FreshPost) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fresh-posts"] });
  const fail = (error: Error) => toast.show({ message: error.message, tone: "error" });
  const send = useMutation({
    mutationFn: ({ text, suggestion_id }: { text: string; suggestion_id?: number }) => api.sendReply(post.id, text, suggestion_id),
    onSuccess: (answer) => {
      toast.show({ message: "task" in answer ? "Sending your reply on X…" : "Sent. Asterick will find it on your profile.", duration: 6000 });
      void queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] });
      return refresh();
    },
    onError: fail,
  });
  const write = useMutation({ mutationFn: () => api.suggestForFresh(post.id), onSuccess: refresh, onError: fail });
  const quote = useEngineRun(() => api.quoteFresh(post.id));
  return { send, write, quote };
}

/** One fresh post to reply under: the post as on X, the options under it, and what autopilot made of it. */
export function ReplyItem({ post, me, now, onDismiss }: { post: FreshPost; me: XAuthor; now: number; onDismiss: (post: FreshPost) => void }) {
  const { send, write, quote } = useReplyItem(post);
  const late = isLate(post, now);
  const label = tier(post.followers);
  const writing = write.isPending || (post.suggest !== null && isOpen(post.suggest));
  const quoting = quote.isPending || (post.quote !== null && isOpen(post.quote));
  const failure = [post.suggest, post.quote].find((task) => task?.state === "failed");
  const notes = post.suggest?.state === "done" ? post.suggest.result?.notes : undefined;

  return (
    <li className={cx("sg-item", late && "late")}>
      <div className="sg-head">
        <span className={cx("fresh-clock", !late && isUrgent(post, now) && "urgent")} title={late ? "Over an hour old: a reply here is seen less" : "Time left before the post is an hour old"}>
          {late ? "late" : clock(timeToLate(post, now))}
        </span>
        {label && <Chip tone={label === "Reach" ? "info" : "accent-soft"}>{label}</Chip>}
        {post.replies_sent > 0 && (
          <Chip tone="accent-soft" title="Your replies to this account">
            {post.replies_sent} {post.replies_sent === 1 ? "reply" : "replies"} here · usual {count(post.median_views)} views
          </Chip>
        )}
        <Button size="sm" variant="ghost" onClick={() => onDismiss(post)}>
          Dismiss
        </Button>
      </div>

      {post.card && <XPostCard post={post.card} thread={post.options.length > 0} />}
      <Seen post={post} />

      {post.options.length > 0 && (
        <ul className="sg-options" aria-label="Replies you can send">
          {post.options.map((option, index) => (
            <OptionRow
              key={option.id}
              option={option}
              me={me}
              primary={index === 0}
              busy={send.isPending}
              onSend={(text) => send.mutate({ text, suggestion_id: text === option.text ? option.id : undefined })}
            />
          ))}
        </ul>
      )}
      <Blindness notes={notes} />

      {!post.reply && (
        <div className="sg-state" data-tone={post.held ? "attention" : undefined}>
          <StateLine post={post} />
          <Button size="sm" loading={writing} onClick={() => write.mutate()}>
            {post.options.length > 0 ? "Write again" : "Write options now"}
          </Button>
          <Button size="sm" variant="ghost" loading={quoting} onClick={() => quote.mutate()}>
            Draft a quote
          </Button>
        </div>
      )}
      {[post.suggest, post.quote].map((task) => task && isOpen(task) && <TaskLine key={task.id} progress={task.progress} state={task.state} />)}
      {failure && <p className="error">{failure.error ?? "That did not work."}</p>}
      <Work trace={`reply:${post.id}`} />
      <ReplyStatus post={post} />
    </li>
  );
}

/** What the vision model read in each picture, or that it has not yet. */
function Seen({ post }: { post: FreshPost }) {
  if (post.pictures.length === 0) return null;
  const reading = post.describe !== null && isOpen(post.describe);
  return (
    <ul className="sg-seen" aria-label="What the pictures show">
      {post.pictures.map((picture, index) => {
        const what = picture.frame ? "Video's first frame" : post.pictures.length > 1 ? `Image ${index + 1}` : "Image";
        return (
          <li key={picture.url}>
            {picture.description ? (
              <>
                <span className="mono">
                  {what} read by {picture.by && picture.by !== "vision" ? picture.by : "the vision model"}:
                </span>{" "}
                {picture.description}
              </>
            ) : (
              <span className="mono">
                {what}: {reading ? "being read now" : post.describe?.state === "failed" ? "could not be read" : "not read yet"}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The first line that applies: why autopilot held back, or why it has not written anything yet. */
function StateLine({ post }: { post: FreshPost }) {
  const autopilot = useAutopilot().data;
  const replies = autopilot?.replies;
  if (post.held) return <span>Not sent by itself: {post.held.why}.</span>;
  if (post.options.length > 0 || !replies || !autopilot) return null;
  if (replies.paused) return <span>Replies paused itself: {replies.paused}. Write one yourself?</span>;
  const mode = modeOf(autopilot, "replies");
  if (mode === "off") return <span>Replies are Off, so nothing is written by itself. Write one yourself?</span>;
  const tooOld = Date.now() - new Date(post.posted_at).getTime() > autopilot.settings.replies.max_age_minutes * 60_000;
  if (mode === "auto" && tooOld) return <span>Too old for Auto. Write one yourself?</span>;
  return <span>{mode === "draft" ? "No draft has been written for this post yet." : "Auto has not reached this post yet."}</span>;
}

/** One reply he can send as it is: his avatar on the thread line, the text, and one tap. */
function OptionRow({ option, me, primary, busy, onSend }: { option: ReplyOption; me: XAuthor; primary: boolean; busy: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useState(option.text);
  const [editing, setEditing] = useState(false);
  const length = [...text].length;
  return (
    <li className="sg-option">
      <Avatar small name={me.name ?? me.handle} src={me.avatar_url} />
      <span>
        <Chip>{KIND_LABEL[option.kind] ?? option.kind}</Chip>
      </span>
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
          <p className="sg-option-text">{text}</p>
          <div className="sg-option-foot">
            <span className={length > MAX_CHARS ? "mono over" : "mono"}>
              {length}/{MAX_CHARS}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button size="sm" variant={primary ? "primary" : "secondary"} icon={Send} loading={busy} disabled={length > MAX_CHARS} onClick={() => onSend(text)}>
              Send
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/** "How this was made": the post's steps, fetched when opened. Shared with DraftItem. */
export function Work({ trace, verdict = "kept" }: { trace: string; verdict?: string }) {
  const [open, setOpen] = useState(false);
  const steps = useQuery({ queryKey: ["x-trace", trace], queryFn: () => api.xTrace(trace), enabled: open });
  return (
    <details className="sg-work" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="mono">How this was made</summary>
      {steps.error && <p className="error">{steps.error.message}</p>}
      {steps.data && <StepTimeline steps={steps.data} verdict={verdict} />}
    </details>
  );
}
