import { ArrowUpRight } from "lucide-react";

import type { FreshPost } from "../api";
import { Button } from "../ui/Button";
import { StatusDot } from "../ui/Status";
import { REASONS } from "./OnX";
import { useReplyActions } from "./useReplyActions";

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * What Asterick knows about the reply sent from this row: that it is looking for it on X, or asking whether a
 * reply it found is the user's, or that it did not find it. Before any attempt, a way to check for a reply the
 * user sent without Asterick watching.
 */
export function ReplyStatus({ post }: { post: FreshPost }) {
  const { check, verify, posted, notPosted } = useReplyActions(post.id);
  const attempt = post.reply;

  if (!attempt) {
    if (post.suggest?.state !== "done") return null;
    return (
      <div className="reply-status">
        <span className="quiet">Already replied from X?</span>
        <Button size="sm" variant="ghost" loading={check.isPending} onClick={() => check.mutate()}>
          Check X for my reply
        </Button>
      </div>
    );
  }

  if (attempt.candidate) {
    const found = attempt.candidate;
    return (
      <div className="reply-status" role="status">
        <StatusDot status="needs-you" />
        <span>
          You replied to @{post.handle} with different words. Is this it?
        </span>
        <p className="post-text">{found.text}</p>
        <a className="link" href={found.url} target="_blank" rel="noreferrer">
          Open it on X <ArrowUpRight aria-hidden="true" />
        </a>
        <div className="fresh-actions">
          <Button size="sm" variant="primary" loading={posted.isPending} onClick={() => posted.mutate({ attempt: attempt.id, link: found.id })}>
            Yes, that's it
          </Button>
          <Button size="sm" loading={notPosted.isPending} onClick={() => notPosted.mutate({ attempt: attempt.id, declined: found.id })}>
            No
          </Button>
        </div>
      </div>
    );
  }

  const unseen = attempt.stage === "unseen";
  return (
    <div className="reply-status" role="status">
      <StatusDot status={unseen ? "needs-you" : "running"} />
      <span>{unseen ? "Not found on X yet." : "Checking X…"}</span>
      {unseen && attempt.last_error && <span className="quiet">{REASONS[attempt.last_error] ?? attempt.last_error}</span>}
      {!unseen && attempt.next_check_at && <span className="quiet mono">next look at {clockTime(attempt.next_check_at)}</span>}
      <div className="fresh-actions">
        {unseen && (
          <Button size="sm" variant="primary" loading={verify.isPending} onClick={() => verify.mutate(attempt.id)}>
            Check again
          </Button>
        )}
        <Button size="sm" loading={posted.isPending} onClick={() => posted.mutate({ attempt: attempt.id })}>
          I posted it
        </Button>
        <Button size="sm" variant="ghost" loading={notPosted.isPending} onClick={() => notPosted.mutate({ attempt: attempt.id })}>
          Didn't post
        </Button>
      </div>
    </div>
  );
}
