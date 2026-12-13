import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send, X } from "lucide-react";
import { useState } from "react";

import { api, type FreshPost, type ReplyOption, type TaskState, type XAuthor } from "../api";
import { count } from "../format";
import { DecisionRow } from "../kit/affect/DecisionInbox";
import { Accordion, type AccordionItem } from "../kit/arc/Accordion";
import { isOpen } from "../shell/tasks";
import { useWriterGate } from "../shell/useModelDown";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { IconButton } from "../ui/IconButton";
import { useToast } from "../ui/Toast";
import { DraftEditor } from "./DraftEditor";
import { clock, isClosing, isLate, tier, timeLeft, timeToLate } from "./fresh";
import { useAutopilot, useEngineRun } from "./hooks";
import { modeOf } from "./pilot";
import { ReplyStatus } from "./ReplyStatus";
import { StepTimeline } from "./StepTimeline";
import { Avatar, XPostCard } from "./XPostCard";
import { friendlyIds } from "../modelNames";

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

/**
 * One fresh post with no reply ready: a single line (who, what they said, the time left, one button) that opens
 * to the post as on X, the options, and what autopilot made of it. It opens itself when something about it needs
 * him: a reply being looked for on X, a task at work, a failure.
 */
export function ReplyItem({ post, me, now, onDismiss }: { post: FreshPost; me: XAuthor; now: number; onDismiss: (post: FreshPost) => void }) {
  const { send, write, quote } = useReplyItem(post);
  const late = isLate(post, now);
  const label = tier(post.followers);
  const writing = write.isPending || (post.suggest !== null && isOpen(post.suggest));
  const quoting = quote.isPending || (post.quote !== null && isOpen(post.quote));
  const failure = [post.suggest, post.quote].find((task) => task?.state === "failed");
  const notes = post.suggest?.state === "done" ? post.suggest.result?.notes : undefined;
  const needsHim = post.reply !== null || writing || quoting || failure !== undefined;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const gate = useWriterGate();
  const [dismissed, setDismissed] = useState(false);
  const open = chosen ?? needsHim;
  const facts = [
    label,
    post.views !== null ? `${count(post.views)} views` : null,
    post.replies_sent > 0 ? `your ${post.replies_sent} ${post.replies_sent === 1 ? "reply" : "replies"} here usually get ${count(post.median_views)} views` : null,
  ].filter(Boolean);

  return (
    <DecisionRow
      className={cx("fresh-row", late && "late")}
      open={open}
      onOpenChange={setChosen}
      answered={dismissed ? "Dismissed" : undefined}
      onGone={() => onDismiss(post)}
      title={
        <>
          <span className="fresh-who">@{post.handle}</span>
          {post.follows_me && <span className="fresh-mutual" title="Follows you back: a reply here counts most on X">follows you</span>}
          <span className="fresh-text truncate">{post.text || "(media only)"}</span>
        </>
      }
      end={
        <>
          <span className="fresh-actions-quiet">
            <IconButton size="sm" icon={X} label="Dismiss" onClick={() => setDismissed(true)} />
          </span>
          <span
            className={cx("fresh-left", (late || isClosing(post, now)) && "attention-text")}
            title={late ? "Over an hour old: a reply here is seen less" : `${clock(timeToLate(post, now))} before the post is an hour old`}
          >
            {timeLeft(post, now)}
          </span>
          {post.options.length > 0 ? (
            <Button size="sm" onClick={() => setChosen(!open)}>
              {post.options.length} {post.options.length === 1 ? "option" : "options"}
            </Button>
          ) : (
            <Button
              size="sm"
              loading={writing}
              {...gate(() => {
                setChosen(true);
                write.mutate();
              })}
            >
              Write options
            </Button>
          )}
        </>
      }
    >
        <div className="fresh-body">
          {post.card && <XPostCard post={post.card} thread={post.options.length > 0} />}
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
              {post.options.length > 0 && (
                <Button size="sm" variant="ghost" loading={writing} {...gate(() => write.mutate())}>
                  Write again
                </Button>
              )}
              <Button size="sm" variant="ghost" loading={quoting} {...gate(() => quote.mutate())}>
                Draft a quote
              </Button>
            </div>
          )}
          {[post.suggest, post.quote].map((task) => task && isOpen(task) && <TaskLine key={task.id} progress={task.progress} state={task.state} />)}
          {failure && <p className="error">{failure.error ?? "That did not work."}</p>}
          {facts.length > 0 && <p className="quiet">{facts.join(" · ")}</p>}
          <Accordion className="sg-folds" label="Behind this post" items={[...seenItem(post), workItem(`reply:${post.id}`)]} />
          <ReplyStatus post={post} />
        </div>
    </DecisionRow>
  );
}

/** What the vision model read in each picture, or that it has not yet: the writer's input, so it is folded. */
function seenItem(post: FreshPost): AccordionItem[] {
  if (post.pictures.length === 0) return [];
  const reading = post.describe !== null && isOpen(post.describe);
  const read = post.pictures.filter((picture) => picture.description).length;
  return [
    {
      id: "seen",
      title: `What the writer saw in ${post.pictures.length === 1 ? "the picture" : `the ${post.pictures.length} pictures`}`,
      meta: read < post.pictures.length ? (reading ? "being read now" : post.describe?.state === "failed" ? "could not be read" : `${read} read`) : undefined,
      content: <SeenList post={post} reading={reading} />,
    },
  ];
}

function SeenList({ post, reading }: { post: FreshPost; reading: boolean }) {
  return (
      <ul className="sg-seen" aria-label="What the pictures show">
        {post.pictures.map((picture, index) => {
          const what = picture.frame ? "Video's first frame" : post.pictures.length > 1 ? `Image ${index + 1}` : "Image";
          return (
            <li key={picture.url}>
              {picture.description ? (
                <>
                  <span className="muted">
                    {what}, read by {picture.by && picture.by !== "vision" ? picture.by : "the vision model"}:
                  </span>{" "}
                  {picture.description}
                </>
              ) : (
                <span className="muted">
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
  if (post.held) return <span>Not sent by itself: {friendlyIds(post.held.why)}.</span>;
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
            <span className={length > MAX_CHARS ? "sg-option-kind over" : "sg-option-kind"}>
              {KIND_LABEL[option.kind] ?? option.kind}
              {length >= 240 && ` · ${length} of ${MAX_CHARS}`}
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

/** The post's steps, fetched once they are asked for. */
export function WorkSteps({ trace, enabled, verdict = "kept" }: { trace: string; enabled: boolean; verdict?: string }) {
  const steps = useQuery({ queryKey: ["x-trace", trace], queryFn: () => api.xTrace(trace), enabled });
  return (
    <>
      {steps.error && <p className="error">{steps.error.message}</p>}
      {steps.data && <StepTimeline steps={steps.data} verdict={verdict} />}
    </>
  );
}

/** "How this was made" as an accordion row: the steps load only once it is opened, as on the story card. */
export const workItem = (trace: string, verdict = "kept"): AccordionItem => ({ id: "work", title: "How this was made", content: (open: boolean) => <WorkSteps trace={trace} enabled={open} verdict={verdict} /> });

/** "How this was made" on its own. Shared with DraftItem. */
export function Work({ trace, verdict = "kept" }: { trace: string; verdict?: string }) {
  return <Accordion className="sg-folds" label="How this was made" items={[workItem(trace, verdict)]} />;
}
