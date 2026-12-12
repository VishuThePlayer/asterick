import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";

import type { Outcome, Post } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { count, relativeTime } from "../format";
import { useTasksRunning } from "../shell/tasks";
import { Button, buttonClass } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { ContextPanel } from "../ui/ContextPanel";
import { DataTable, type Column } from "../ui/DataTable";
import { Stat } from "../ui/StatStrip";
import { Analytics } from "./Analytics";
import { useMyPosts, useRefreshMyPosts } from "./hooks";
import { ShipLogPanel } from "./ShipLogPanel";
import { XPostCard } from "./XPostCard";

/** How his posts are doing, then every post on his account, each with who wrote it and how it stands among his own. */
export function YourPosts() {
  return (
    <ScrollPage wide>
      <Analytics />
      <ShipLogPanel />
      <Posts />
    </ScrollPage>
  );
}

/** Who wrote it: his own words, Asterick's that he changed, Asterick's as written, or what autopilot sent. */
function writerText(outcome: Outcome | null): string {
  if (!outcome) return "–";
  if (outcome.autopilot) return "autopilot";
  return outcome.writer === "him" ? "you" : outcome.writer === "edited" ? "you, edited" : "Asterick";
}

/** Where it stands among his own posts of the kind, 0 to 100; "–" until it is a day old. */
const standingText = (outcome: Outcome | null) => (outcome?.standing == null ? "–" : Math.round(outcome.standing).toString());

/** Every post on his account; a row opens its numbers. */
function Posts() {
  const posts = useMyPosts();
  const refresh = useRefreshMyPosts();
  const reading = useTasksRunning(["x.refresh_own"]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = posts.data ?? [];
  const selected = all.find((post) => post.id === selectedId);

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
    { key: "by", header: "By", cell: (post) => <span className="mono">{writerText(post.outcome)}</span> },
    { key: "views", header: "Views", numeric: true, cell: (post) => count(post.views) },
    { key: "standing", header: "Standing", numeric: true, cell: (post) => standingText(post.outcome) },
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
        Views at 2 h: {count(post.outcome?.views_2h ?? null)} · at 24 h: {count(post.outcome?.views_24h ?? null)} · latest: {count(post.views)}
      </p>
      {post.outcome && (
        <p className="mono">
          Written by {writerText(post.outcome)}
          {post.outcome.standing === null
            ? " · ranked once it is a day old"
            : ` · stands at ${Math.round(post.outcome.standing)} of 100 among your ${post.outcome.kind === "reply" ? "replies" : "posts"}`}
          {post.outcome.reach !== null && ` · ${Math.round(post.outcome.reach)} views per 1,000 of the parent's`}
        </p>
      )}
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
