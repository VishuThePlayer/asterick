import { ArrowUpRight, RefreshCw } from "lucide-react";

import { count, relativeTime } from "../format";
import { DecisionItem, DecisionList } from "../kit/affect/DecisionInbox";
import { ActionButton } from "../kit/arc/ActionButton";
import { useTasksRunning } from "../shell/tasks";
import { buttonClass } from "../ui/Button";
import { StatusDot } from "../ui/Status";
import { TOO_OLD_MS } from "./fresh";
import { useMyPosts, useNow, useRefreshMyPosts } from "./hooks";

/** His own posts in their first hour, when answering the replies they get counts most. Hidden when there are none. */
export function LivePosts() {
  const posts = useMyPosts().data ?? [];
  const refresh = useRefreshMyPosts();
  const reading = useTasksRunning(["x.refresh_own"]);
  const now = useNow(60_000);
  const live = posts.filter((post) => !post.is_reply && post.created_at && now - new Date(post.created_at).getTime() < TOO_OLD_MS);
  if (live.length === 0) return null;

  return (
    <section className="x-sub">
      <div className="section-head">
        <h3 className="x-sub-title">Your live posts</h3>
        <ActionButton size="sm" variant="secondary" icon={RefreshCw} label="Refresh numbers" pendingLabel="Reading X" successLabel="Up to date" disabled={reading} onAction={() => refresh.mutateAsync()} onActionError={() => undefined} />
      </div>
      <DecisionList label="Your live posts">
        {live.map((post) => (
          <DecisionItem
            key={post.id}
            mark={<StatusDot status="running" />}
            title={(post.text || "(media only)").split("\n")[0]}
            note={[post.created_at ? relativeTime(post.created_at) : null, `${count(post.views)} views`, `${count(post.replies)} replies`].filter(Boolean).join(" · ")}
            actions={
              <a className={buttonClass({ size: "sm", variant: "ghost" })} href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
                <span className="btn-content">
                  Open on X <ArrowUpRight aria-hidden="true" />
                </span>
              </a>
            }
          />
        ))}
      </DecisionList>
    </section>
  );
}
