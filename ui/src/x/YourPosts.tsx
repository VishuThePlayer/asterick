import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";

import type { Post } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { count, median, relativeTime } from "../format";
import { useTasksRunning } from "../shell/tasks";
import { Button, buttonClass } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { ContextPanel } from "../ui/ContextPanel";
import { DataTable, type Column } from "../ui/DataTable";
import { Stat } from "../ui/StatStrip";
import { Analytics } from "./Analytics";
import { useMyPosts, useRefreshMyPosts } from "./hooks";
import { XPostCard } from "./XPostCard";

/** How his posts are doing, then every post he made, each against the median of its kind. */
export function YourPosts() {
  return (
    <ScrollPage wide>
      <Analytics />
      <Posts />
    </ScrollPage>
  );
}

const viewsOf = (posts: Post[]) => posts.flatMap((post) => (post.views === null ? [] : [post.views]));

/** His posts, each against the median of its kind; a row opens its numbers. */
function Posts() {
  const posts = useMyPosts();
  const refresh = useRefreshMyPosts();
  const reading = useTasksRunning(["x.refresh_own"]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = posts.data ?? [];
  const selected = all.find((post) => post.id === selectedId);
  const medians = {
    reply: median(viewsOf(all.filter((post) => post.is_reply))),
    original: median(viewsOf(all.filter((post) => !post.is_reply))),
  };
  const times = (post: Post) => {
    const base = post.is_reply ? medians.reply : medians.original;
    return post.views === null || !base ? "–" : `${(post.views / base).toFixed(1)}×`;
  };

  const columns: Column<Post>[] = [
    { key: "posted", header: "Posted", cell: (post) => <span className="mono">{post.created_at ? relativeTime(post.created_at) : "–"}</span> },
    {
      key: "post",
      header: "Post",
      grow: true,
      cell: (post) => (
        <>
          {post.is_reply && <span className="mono">reply{post.reply_to_handle && ` to @${post.reply_to_handle}`} · </span>}
          {post.text || "(media only)"}
        </>
      ),
    },
    { key: "views", header: "Views", numeric: true, cell: (post) => count(post.views) },
    { key: "times", header: "× median", numeric: true, cell: times },
    { key: "likes", header: "Likes", numeric: true, cell: (post) => count(post.likes) },
    { key: "replies", header: "Replies", numeric: true, cell: (post) => count(post.replies) },
  ];

  return (
    <>
      <DataTable
        label="Your posts"
        columns={columns}
        rows={posts.data}
        rowKey={(post) => post.id}
        loading={posts.isLoading}
        error={posts.error?.message}
        onRetry={() => void posts.refetch()}
        empty="Nothing tracked yet. Refresh from X to read your posts."
        selectedKey={selectedId}
        onRowClick={(post) => setSelectedId(post.id === selectedId ? null : post.id)}
        toolbar={
          <Button size="sm" icon={RefreshCw} loading={refresh.isPending || reading} onClick={() => refresh.mutate()}>
            Refresh from X
          </Button>
        }
      />
      <ContextPanel open={Boolean(selected)} title={selected?.is_reply ? "Reply" : "Post"} subtitle={selected?.created_at ? relativeTime(selected.created_at) : undefined} onClose={() => setSelectedId(null)}>
        {selected && <PostDetails post={selected} />}
      </ContextPanel>
    </>
  );
}

function PostDetails({ post }: { post: Post }) {
  return (
    <div className="post-details">
      {post.card ? <XPostCard post={post.card} /> : <p className="post-text">{post.text || "(media only)"}</p>}
      <div className="post-chips">
        {post.is_reply && <Chip>{post.reply_to_handle ? `Reply to @${post.reply_to_handle}` : "Reply"}</Chip>}
        {post.media_type && post.media_type !== "none" && <Chip>{post.media_type}</Chip>}
      </div>
      <div className="stat-row">
        <Stat label="Views" value={count(post.views)} />
        <Stat label="Likes" value={count(post.likes)} />
        <Stat label="Replies" value={count(post.replies)} />
        <Stat label="Reposts" value={count(post.reposts)} />
      </div>
      <p className="mono">
        Views at 2 h: {count(post.views_at_2h)} · at 24 h: {count(post.views_at_24h)} · latest: {count(post.views)}
      </p>
      <p className="mono">
        {post.captured_at && `Numbers from ${relativeTime(post.captured_at)}`}
        {post.followers !== null && ` · ${count(post.followers)} followers then`}
        {post.parent_views !== null && ` · the parent had ${count(post.parent_views)} views`}
      </p>
      <a className={buttonClass()} href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
        Open on X <ArrowUpRight aria-hidden="true" />
      </a>
    </div>
  );
}
