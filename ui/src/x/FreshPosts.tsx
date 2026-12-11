import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { api, type ComposeResult, type FreshPost } from "../api";
import { count } from "../format";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Textarea } from "../ui/Field";
import { useToast } from "../ui/Toast";
import { useEngineRun, useFreshPosts, useNow } from "./hooks";

/** The clock turns urgent when a post has this long left, as a reply under it is seen less and less. */
const URGENT_MS = 30 * 60_000;

const KIND_LABEL: Record<string, string> = {
  add: "Adds a detail",
  experience: "From experience",
  question: "Question",
};

/** "1:12:05", counting down to the moment the post turns 2 hours old. */
function clock(expires: string, now: number): string {
  const seconds = Math.max(0, Math.floor((new Date(expires).getTime() - now) / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

/** Posts from the accounts it watches that are under 2 hours old, best accounts for you first. */
export function FreshPosts() {
  const fresh = useFreshPosts();
  const now = useNow();
  // A post that just ran out leaves the list without waiting for the next fetch.
  const posts = (fresh.data ?? []).filter((post) => new Date(post.expires_at).getTime() > now);

  return (
    <section className="fresh">
      <h2 className="section-title">Fresh posts</h2>
      {posts.length === 0 ? (
        <p className="quiet">
          {fresh.isLoading ? "Loading…" : "Nothing fresh right now. New posts from the accounts below show up here for 2 hours."}
        </p>
      ) : (
        <ul className="fresh-list">
          {posts.map((post) => (
            <FreshRow key={post.id} post={post} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FreshRow({ post, now }: { post: FreshPost; now: number }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fresh-posts"] });
  const suggest = useMutation({ mutationFn: () => api.suggestForFresh(post.id), onSettled: refresh });
  const quote = useEngineRun(() => api.quoteFresh(post.id));
  const dismiss = useMutation({ mutationFn: () => api.dismissFresh(post.id), onSuccess: refresh });
  const left = new Date(post.expires_at).getTime() - now;

  const quoted = () =>
    quote.mutate(undefined, {
      onSuccess: (report) => {
        refresh();
        toast.show({ message: report?.drafts.length ? "Quote drafts are in the Queue" : "No quote draft passed the checks" });
      },
    });

  return (
    <li className="fresh-row">
      <div className="fresh-head">
        <span className={left < URGENT_MS ? "fresh-clock urgent" : "fresh-clock"} title="Time left before the post is 2 hours old">
          {clock(post.expires_at, now)}
        </span>
        <a className="link" href={`https://x.com/${post.handle}/status/${post.id}`} target="_blank" rel="noreferrer">
          @{post.handle}
        </a>
        {post.followers !== null && <Chip tone="muted">{count(post.followers)} followers</Chip>}
        {post.replies_sent > 0 && (
          <Chip tone="accent-soft" title="Your replies to this account">
            you: {post.replies_sent} {post.replies_sent === 1 ? "reply" : "replies"}, median {count(post.median_views)}, best {count(post.max_views)} views
          </Chip>
        )}
      </div>
      <p className="post-text">{post.text}</p>
      <span className="mono">
        {count(post.views)} views · {count(post.replies)} replies
      </span>
      <div className="fresh-actions">
        <Button size="sm" variant="primary" loading={suggest.isPending} onClick={() => suggest.mutate()}>
          Suggest a reply
        </Button>
        <Button size="sm" loading={quote.isPending} onClick={quoted}>
          Draft a quote
        </Button>
        <Button size="sm" variant="ghost" onClick={() => dismiss.mutate()}>
          Dismiss
        </Button>
      </div>
      {(suggest.error ?? quote.error) && <p className="error">{(suggest.error ?? quote.error)?.message}</p>}
      {suggest.data && (
        <>
          <ul className="reply-list">
            {suggest.data.replies.map((reply) => (
              <SuggestedReply key={reply.text} postId={post.id} kind={reply.kind} text={reply.text} />
            ))}
          </ul>
          {suggest.data.replies.length === 0 && <p className="quiet">Every option broke the house rules. Try again.</p>}
        </>
      )}
    </li>
  );
}

function openedMessage(result: ComposeResult): string {
  if (result.kind === "awaiting_user") return "Opened X's compose window — press Post there";
  return "Opened on X — press Post there";
}

/** One suggested reply; editing it changes what is written into X's composer. Nothing is sent from here. */
function SuggestedReply({ postId, kind, text: initial }: { postId: string; kind: string; text: string }) {
  const toast = useToast();
  const [text, setText] = useState(initial);
  const open = useMutation({
    mutationFn: () => api.composeReply(postId, text),
    onSuccess: (result) => {
      if (result.kind === "awaiting_user") window.open(result.intent_url, "_blank", "noopener");
      toast.show({ message: openedMessage(result), duration: 8000 });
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
