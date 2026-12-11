import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { api, type ComposeResult, type FreshPost, type TaskState } from "../api";
import { count } from "../format";
import { isOpen } from "../shell/tasks";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Textarea } from "../ui/Field";
import { useToast } from "../ui/Toast";
import { byPriority, isLate, isUrgent, timeToLate } from "./fresh";
import { useAuthors, useEngineRun, useFreshPosts, useNow } from "./hooks";
import { ReplyStatus } from "./ReplyStatus";
import { noteDismissed } from "./useReplyPostedToast";

const KIND_LABEL: Record<string, string> = {
  add: "Adds a detail",
  experience: "From experience",
  question: "Question",
};

/** "42:05", counting down to the moment the post turns an hour old. */
function clock(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Big accounts bring reach; small ones in his niche bring people who answer back. */
function tier(followers: number | null): string | null {
  if (followers === null) return null;
  if (followers >= 100_000) return "Reach";
  if (followers >= 500 && followers <= 20_000) return "Relationship";
  return null;
}

/**
 * Posts from the accounts it watches that are under 2 hours old: those under an hour first, fastest first.
 * `linkSetup` points the empty line at the list of accounts, which only the laptop has.
 */
export function FreshPosts({ linkSetup = false }: { linkSetup?: boolean }) {
  const fresh = useFreshPosts();
  const cadence = useAuthors().data?.reply_loop.cadence_minutes;
  const now = useNow();
  // The order moves once a minute, so a row does not jump while a reply is being written.
  const minute = useNow(60_000);
  // A post that just ran out leaves the list without waiting for the next fetch, unless its reply is being looked for.
  const posts = byPriority((fresh.data ?? []).filter((post) => post.reply || new Date(post.expires_at).getTime() > now), minute);

  if (posts.length === 0) {
    if (fresh.isLoading) return <p className="quiet">Loading…</p>;
    const every = cadence ? `Each account is read every ${cadence} min.` : "";
    return (
      <p className="quiet">
        Nothing fresh. {linkSetup ? <Link className="link" to="/x/setup#accounts">{every || "See the accounts it reads."}</Link> : every}
      </p>
    );
  }
  return (
    <section className="fresh">
      <h2 className="section-title">Fresh posts</h2>
      <ul className="fresh-list">
        {posts.map((post) => (
          <FreshRow key={post.id} post={post} now={now} />
        ))}
      </ul>
    </section>
  );
}

function FreshRow({ post, now }: { post: FreshPost; now: number }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fresh-posts"] });
  // The suggestions and the quote drafts belong to the post, not to this page: they come from its tasks.
  const suggest = useMutation({
    mutationFn: () => api.suggestForFresh(post.id),
    onSuccess: refresh,
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  const quote = useEngineRun(() => api.quoteFresh(post.id));
  const dismiss = useMutation({
    mutationFn: () => api.dismissFresh(post.id),
    onSuccess: () => {
      noteDismissed(post.id);
      return refresh();
    },
  });
  const late = isLate(post, now);
  const label = tier(post.followers);
  const suggesting = post.suggest !== null && isOpen(post.suggest);
  const quoting = post.quote !== null && isOpen(post.quote);
  const failure = [post.suggest, post.quote].find((task) => task?.state === "failed");
  const options = post.suggest?.state === "done" ? post.suggest.result : null;

  return (
    <li className={late ? "fresh-row late" : "fresh-row"}>
      <div className="fresh-head">
        {late ? (
          <span className="fresh-clock" title="Over an hour old: a reply here is seen less. It leaves the list at 2 hours.">
            late
          </span>
        ) : (
          <span className={isUrgent(post, now) ? "fresh-clock urgent" : "fresh-clock"} title="Time left before the post is an hour old">
            {clock(timeToLate(post, now))}
          </span>
        )}
        <a className="link" href={`https://x.com/${post.handle}/status/${post.id}`} target="_blank" rel="noreferrer">
          @{post.handle}
        </a>
        {label && <Chip tone={label === "Reach" ? "info" : "accent-soft"}>{label}</Chip>}
        {post.images > 0 && <Chip tone="muted">{post.images === 1 ? "image" : `${post.images} images`}</Chip>}
        {post.quoted_id && <Chip tone="muted">{post.quoted_text ? `quotes @${post.quoted_handle ?? "someone"}` : "quotes a post"}</Chip>}
        {post.replies_sent > 0 && (
          <Chip tone="accent-soft" title="Your replies to this account">
            you: {post.replies_sent} {post.replies_sent === 1 ? "reply" : "replies"}, median {count(post.median_views)}, best {count(post.max_views)} views
          </Chip>
        )}
      </div>
      <p className="post-text">{post.text}</p>
      <span className="mono">
        {count(post.views)} views · {count(post.replies)} replies
        {post.followers !== null && ` · ${count(post.followers)} followers`}
      </span>
      <div className="fresh-actions">
        <Button size="sm" variant="primary" loading={suggest.isPending || suggesting} onClick={() => suggest.mutate()}>
          {post.suggest?.state === "failed" ? "Try again" : options ? "Suggest again" : "Suggest a reply"}
        </Button>
        <Button size="sm" loading={quote.isPending || quoting} onClick={() => quote.mutate()}>
          Draft a quote
        </Button>
        <Button size="sm" variant="ghost" onClick={() => dismiss.mutate()}>
          Dismiss
        </Button>
      </div>
      {[post.suggest, post.quote].map((task) => task && isOpen(task) && <TaskLine key={task.id} progress={task.progress} state={task.state} />)}
      {failure && <p className="error">{failure.error ?? "That did not work."}</p>}
      {options && (
        <>
          <ul className="reply-list">
            {options.replies.map((reply) => (
              <SuggestedReply key={reply.text} postId={post.id} kind={reply.kind} text={reply.text} />
            ))}
          </ul>
          {options.replies.length === 0 && <p className="quiet">Every option broke the house rules. Try again.</p>}
          <Blindness notes={options.notes} />
        </>
      )}
      <ReplyStatus post={post} />
    </li>
  );
}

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

function openedMessage(result: ComposeResult): string {
  if (result.kind === "awaiting_user") return "Opened X's compose window — press Post there";
  return "Opened on X — press Post there";
}

/** One suggested reply; editing it changes what is written into X's composer. Nothing is sent from here. */
function SuggestedReply({ postId, kind, text: initial }: { postId: string; kind: string; text: string }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [text, setText] = useState(initial);
  const open = useMutation({
    mutationFn: () => api.composeReply(postId, text),
    onSuccess: (result) => {
      if (result.kind === "awaiting_user") window.open(result.intent_url, "_blank", "noopener");
      toast.show({ message: openedMessage(result), duration: 8000 });
      return queryClient.invalidateQueries({ queryKey: ["fresh-posts"] });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  return (
    <li className="reply-option">
      <Chip>{KIND_LABEL[kind] ?? kind}</Chip>
      <Textarea value={text} rows={2} aria-label="Reply text" onChange={(event) => setText(event.target.value)} />
      <Button variant="primary" icon={ArrowUpRight} loading={open.isPending} onClick={() => open.mutate()}>
        Reply on X
      </Button>
    </li>
  );
}
