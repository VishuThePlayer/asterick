import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";

import { api, type FreshPost, type ReplySuggestions, type Task, type XPost } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { isOpen } from "../shell/tasks";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Input } from "../ui/Field";
import { SkeletonList } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { DraftItem } from "./DraftItem";
import { DraftNextButton } from "./DraftNextButton";
import { byPriority } from "./fresh";
import { useDrafts, useFreshPosts, useMe, useNow } from "./hooks";
import { LivePosts } from "./LivePosts";
import { NewsRow } from "./NewsRow";
import { OnXStrip } from "./OnX";
import { Blindness, ReplyItem, TaskLine } from "./ReplyItem";
import { buildQueue } from "./stories";
import { UNDO_WINDOW_MS, useDeferredDiscard } from "./useDeferredDiscard";
import { useDraftTriage } from "./useDraftTriage";
import { noteDismissed } from "./useReplyPostedToast";
import { XPostCard } from "./XPostCard";

const DISMISS_REASONS = ["not my topic", "nothing to add", "bad options", "too late", "sensitive"];

/** Dismissing a reply target: hidden at once, committed after the undo window, with one-tap reasons. */
function useTargetTriage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const commit = useCallback(
    (id: string, reason?: string) => {
      noteDismissed(id);
      void api.dismissFresh(id, reason).finally(() => queryClient.invalidateQueries({ queryKey: ["fresh-posts"] }));
    },
    [queryClient],
  );
  const { heldIds, discard, undo, flush } = useDeferredDiscard<string>(commit);
  useEffect(() => {
    if (heldIds.length === 0) return;
    const id = toast.show({
      message: "Post dismissed",
      action: { label: "Undo", icon: Undo2, onClick: undo },
      choices: DISMISS_REASONS.map((reason) => ({ label: reason, onClick: () => flush(reason) })),
      duration: UNDO_WINDOW_MS,
      pauseOnHover: false,
    });
    return () => toast.dismiss(id);
  }, [heldIds, toast, undo, flush]);
  return { isHeld: (post: FreshPost) => heldIds.includes(post.id), dismiss: (post: FreshPost) => discard([post.id]) };
}

/** What is left for him: reply targets first, then his posts waiting to go out by themselves. */
export function Suggestions() {
  const fresh = useFreshPosts();
  const drafts = useDrafts();
  const triage = useDraftTriage();
  const targetsTriage = useTargetTriage();
  const me = useMe();
  const now = useNow();
  // The order moves once a minute, so a row does not jump under the pointer.
  const minute = useNow(60_000);
  const targets = byPriority(
    (fresh.data ?? []).filter((post) => !targetsTriage.isHeld(post) && (post.reply || new Date(post.expires_at).getTime() > now)),
    minute,
  );
  const waiting = drafts.data?.filter((draft) => !triage.isHeld(draft) && draft.auto?.state !== "scheduled");
  const queue = waiting ? buildQueue(waiting) : null;

  return (
    <ScrollPage>
      <LivePosts />
      {queue && <OnXStrip rows={queue.onX} />}
      {(fresh.isLoading || drafts.isLoading) && <SkeletonList rows={2} height={220} />}
      {fresh.error && <p className="error">{fresh.error.message}</p>}
      {drafts.error && <p className="error">{drafts.error.message}</p>}
      <ul className="sg-list">
        {targets.map((post) => (
          <ReplyItem key={post.id} post={post} me={me} now={now} onDismiss={targetsTriage.dismiss} />
        ))}
        {queue?.stories.map((story) => (
          <DraftItem key={story.key} story={story} me={me} onDiscard={triage.discard} />
        ))}
      </ul>
      {queue && fresh.data && targets.length === 0 && queue.stories.length === 0 && (
        <EmptyState title="Nothing needs you.">
          Autopilot is handling the rest.{" "}
          <Link className="link" to="/x/automation">
            See what it did.
          </Link>
        </EmptyState>
      )}
      <PasteLink />
      <Stories />
    </ScrollPage>
  );
}

/** Any post by its link: one row, and the options for the last few links pasted. */
function PasteLink() {
  const [url, setUrl] = useState("");
  const queryClient = useQueryClient();
  // The last few links with their options, kept on the server: a link pasted before lunch still shows them.
  const links = useQuery({ queryKey: ["suggested-links"], queryFn: api.suggestedLinks });
  const suggest = useMutation({
    mutationFn: (link: string) => api.suggestReplies(link),
    onSuccess: () => {
      setUrl("");
      return queryClient.invalidateQueries({ queryKey: ["suggested-links"] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim()) suggest.mutate(url.trim());
  };
  return (
    <section className="sg-list" aria-label="Reply to any post">
      <form className="reply-form" onSubmit={submit}>
        <Input value={url} aria-label="Post link" placeholder="https://x.com/someone/status/…" onChange={(event) => setUrl(event.target.value)} />
        <Button type="submit" variant="primary" loading={suggest.isPending} disabled={!url.trim()}>
          Suggest replies
        </Button>
      </form>
      {suggest.error && <p className="error">{suggest.error.message}</p>}
      {(links.data ?? []).map((task) => (
        <LinkResult key={task.id} task={task} />
      ))}
    </section>
  );
}

/** A pasted post as the card draws it, from what the reply writer was shown. */
function linkedPost(result: ReplySuggestions): XPost {
  const { post } = result;
  return {
    handle: post.handle,
    name: null,
    avatar_url: null,
    verified: null,
    id: post.id,
    posted_at: null,
    text: post.text,
    media: [],
    quoted: null,
    counts: { replies: post.replies, reposts: null, likes: null, views: post.views },
    captured_at: null,
  };
}

/** One pasted link: while it works its stage, when it fails why, when it is done the post and its options. */
function LinkResult({ task }: { task: Task<ReplySuggestions> }) {
  if (isOpen(task)) return <TaskLine progress={task.progress} state={task.state} />;
  if (task.state === "failed") return <p className="error">{task.error ?? "That did not work."}</p>;
  const result = task.result;
  if (task.state !== "done" || !result) return null;
  return (
    <div className="sg-item">
      <XPostCard post={linkedPost(result)} thread={result.replies.length > 0} />
      <ul className="sg-options">
        {result.replies.map((reply) => (
          <li key={reply.text} className="sg-option">
            <p className="sg-option-text">{reply.text}</p>
            <div className="sg-option-foot">
              <span className="mono">{reply.kind}</span>
              <a className="link" href={reply.intent_url} target="_blank" rel="noreferrer">
                Reply on X
              </a>
            </div>
          </li>
        ))}
      </ul>
      {result.replies.length === 0 && <p className="quiet">Every option broke the house rules. Try again.</p>}
      <Blindness notes={result.notes} />
    </div>
  );
}

/** The news the engine can draft from, folded, and the button that drafts the next story. */
function Stories() {
  const news = useQuery({ queryKey: ["x-feed"], queryFn: api.newsFeed });
  return (
    <section className="stories" aria-label="Stories">
      <div className="section-head">
        {news.data && news.data.length > 0 ? (
          <details className="stories-fold">
            <summary className="mono">{news.data.length} stories to draft from</summary>
            <div className="news-run">
              {news.data.map((item) => item.story && <NewsRow key={item.id} story={item.story} time={item.created_at} />)}
            </div>
          </details>
        ) : (
          <span />
        )}
        <DraftNextButton variant="secondary" size="sm" />
      </div>
    </section>
  );
}
