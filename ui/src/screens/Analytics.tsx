import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { api, type Post } from "../api";
import { Figure } from "../components/Figure";
import { ScrollPage } from "../components/ScrollPage";
import { count, median, relativeTime } from "../format";
import { useMyPosts } from "../x/hooks";

const THIRTY_DAYS_MS = 30 * 86_400_000;

export function useRefreshMyPosts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.refreshMyPosts,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["my-posts"] }),
  });
}

export function Analytics() {
  const posts = useMyPosts();
  const refresh = useRefreshMyPosts();
  const all = posts.data ?? [];
  const originals = all.filter((post) => !post.is_reply);
  const replies = all.filter((post) => post.is_reply);
  const recent = all.filter((post) => post.created_at && Date.now() - new Date(post.created_at).getTime() < THIRTY_DAYS_MS);
  const views = (list: Post[]) => list.flatMap((post) => (post.views === null ? [] : [post.views]));

  return (
    <ScrollPage wide>
      <div className="actions-row">
        <button type="button" className="primary-btn" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          <RefreshCw aria-hidden="true" />
          {refresh.isPending ? "Reading X…" : "Refresh from X"}
        </button>
        {refresh.data && (
          <span className="mono">
            Read {refresh.data.seen} posts, {refresh.data.new} new
          </span>
        )}
      </div>
      {refresh.error && <p className="error">{refresh.error.message}</p>}

      <div className="figures">
        <Figure label="Views · 30 days" value={count(views(recent).reduce((sum, value) => sum + value, 0))} />
        <Figure label="Median · originals" value={count(median(views(originals)))} />
        <Figure label="Median · replies" value={count(median(views(replies)))} />
        <Figure label="Best post" value={count(Math.max(0, ...views(all)))} />
      </div>

      <section className="posts-section">
        <h2>Your posts <span className="mono">{all.length} tracked</span></h2>
        {posts.error && <p className="error">{String(posts.error)}</p>}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Posted</th>
                <th>Post</th>
                <th className="num">Views</th>
                <th className="num">Likes</th>
                <th className="num">Replies</th>
                <th className="num">Reads</th>
              </tr>
            </thead>
            <tbody>
              {all.map((post) => (
                <tr key={post.id}>
                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{post.created_at ? relativeTime(post.created_at) : "–"}</td>
                  <td className="post-cell">
                    <a className="clamp" href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
                      {post.is_reply && <span className="mono">reply · </span>}
                      {post.text || "(media only)"}
                    </a>
                  </td>
                  <td className="num">{count(post.views)}</td>
                  <td className="num">{count(post.likes)}</td>
                  <td className="num">{count(post.replies)}</td>
                  <td className="num muted">{post.snapshots}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {posts.data?.length === 0 && <p className="quiet">Nothing tracked yet. Press Refresh from X.</p>}
      </section>
    </ScrollPage>
  );
}
