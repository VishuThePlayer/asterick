import { ArrowUpRight, RefreshCw } from "lucide-react";

import { count, relativeTime } from "../format";
import { useTasksRunning } from "../shell/tasks";
import { Button, buttonClass } from "../ui/Button";
import { TOO_OLD_MS } from "./fresh";
import { useMyPosts, useNow, useRefreshMyPosts } from "./hooks";
import { XPostCard } from "./XPostCard";

/** His own posts in their first hour, when answering the replies they get counts most. Hidden when there are none. */
export function LivePosts() {
  const posts = useMyPosts().data ?? [];
  const refresh = useRefreshMyPosts();
  const reading = useTasksRunning(["x.refresh_own"]);
  const now = useNow(60_000);
  const live = posts.filter((post) => !post.is_reply && post.created_at && now - new Date(post.created_at).getTime() < TOO_OLD_MS);
  if (live.length === 0) return null;

  return (
    <section className="fresh">
      <div className="section-head">
        <h2 className="section-title">Your live posts</h2>
        <Button size="sm" icon={RefreshCw} loading={refresh.isPending || reading} onClick={() => refresh.mutate()}>
          Refresh numbers
        </Button>
      </div>
      <ul className="sg-list">
        {live.map((post) => (
          <li key={post.id} className="sg-item">
            {post.card ? (
              <XPostCard post={post.card} />
            ) : (
              <p className="post-text">{post.text || "(media only)"}</p>
            )}
            <div className="sg-head">
              <span className="mono">
                {post.created_at && relativeTime(post.created_at)} · {count(post.views)} views · {count(post.replies)} replies
              </span>
              <a className={buttonClass({ size: "sm" })} href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
                Open on X <ArrowUpRight aria-hidden="true" />
              </a>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
