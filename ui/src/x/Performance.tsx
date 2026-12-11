import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";

import { api, type Post } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { count, median, relativeTime } from "../format";
import { buttonClass, Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { ContextPanel } from "../ui/ContextPanel";
import { DataTable, type Column } from "../ui/DataTable";
import { Stat } from "../ui/StatStrip";
import { ReportPanel } from "./ReportPanel";
import { useToast } from "../ui/Toast";
import { useMyPosts } from "./hooks";

const THIRTY_DAYS_MS = 30 * 86_400_000;

export function useRefreshMyPosts() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: api.refreshMyPosts,
    onSuccess: (result) => {
      toast.show({ message: `Read ${result.seen} posts, ${result.new} new` });
      return queryClient.invalidateQueries({ queryKey: ["my-posts"] });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
}

const COLUMNS: Column<Post>[] = [
  { key: "posted", header: "Posted", cell: (post) => <span className="mono">{post.created_at ? relativeTime(post.created_at) : "–"}</span> },
  {
    key: "post",
    header: "Post",
    grow: true,
    cell: (post) => (
      <>
        {post.is_reply && <span className="mono">reply · </span>}
        {post.text || "(media only)"}
      </>
    ),
  },
  { key: "views", header: "Views", numeric: true, cell: (post) => count(post.views) },
  { key: "likes", header: "Likes", numeric: true, cell: (post) => count(post.likes) },
  { key: "replies", header: "Replies", numeric: true, cell: (post) => count(post.replies) },
  { key: "reads", header: "Reads", numeric: true, cell: (post) => <span className="muted">{post.snapshots}</span> },
];

export function Performance() {
  const posts = useMyPosts();
  const refresh = useRefreshMyPosts();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = posts.data ?? [];
  const selected = all.find((post) => post.id === selectedId);
  const originals = all.filter((post) => !post.is_reply);
  const replies = all.filter((post) => post.is_reply);
  const recent = all.filter((post) => post.created_at && Date.now() - new Date(post.created_at).getTime() < THIRTY_DAYS_MS);
  const views = (list: Post[]) => list.flatMap((post) => (post.views === null ? [] : [post.views]));

  return (
    <ScrollPage wide>
      <ReportPanel />
      <div className="stat-row">
        <Stat label="Views · 30 days" value={count(views(recent).reduce((sum, value) => sum + value, 0))} />
        <Stat label="Median · originals" value={count(median(views(originals)))} />
        <Stat label="Median · replies" value={count(median(views(replies)))} />
        <Stat label="Best post" value={count(Math.max(0, ...views(all)))} />
      </div>

      <section className="posts-section">
        <h2 className="section-title">
          Your posts <span className="mono">{all.length} tracked</span>
        </h2>
        <DataTable
          label="Your posts"
          columns={COLUMNS}
          rows={posts.data}
          rowKey={(post) => post.id}
          loading={posts.isLoading}
          error={posts.error?.message}
          onRetry={() => void posts.refetch()}
          empty="Nothing tracked yet. Refresh from X to read your posts."
          selectedKey={selectedId}
          onRowClick={(post) => setSelectedId(post.id === selectedId ? null : post.id)}
          toolbar={
            <Button size="sm" icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate()}>
              Refresh from X
            </Button>
          }
        />
      </section>

      <ContextPanel open={Boolean(selected)} title={selected?.is_reply ? "Reply" : "Post"} subtitle={selected?.created_at ? relativeTime(selected.created_at) : undefined} onClose={() => setSelectedId(null)}>
        {selected && <PostDetails post={selected} />}
      </ContextPanel>
    </ScrollPage>
  );
}

function PostDetails({ post }: { post: Post }) {
  return (
    <div className="post-details">
      <p className="post-text">{post.text || "(media only)"}</p>
      <div className="post-chips">
        {post.is_reply && <Chip>Reply</Chip>}
        {post.media_type && <Chip>{post.media_type}</Chip>}
      </div>
      <div className="stat-row">
        <Stat label="Views" value={count(post.views)} />
        <Stat label="Likes" value={count(post.likes)} />
        <Stat label="Replies" value={count(post.replies)} />
        <Stat label="Reposts" value={count(post.reposts)} />
      </div>
      <p className="mono">
        Read {post.snapshots} {post.snapshots === 1 ? "time" : "times"}
        {post.captured_at && ` · last ${relativeTime(post.captured_at)}`}
        {post.followers !== null && ` · ${count(post.followers)} followers then`}
      </p>
      <a className={buttonClass()} href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
        Open on X <ArrowUpRight aria-hidden="true" />
      </a>
    </div>
  );
}
