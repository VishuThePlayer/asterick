import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api, type FeedItem, type Post, type Rule } from "../api";
import { count, relativeTime } from "../format";
import { useMedianViews } from "./hooks";

/** Only worth a mention when a post clearly beat the usual. */
const NOTABLE_MULTIPLE = 1.5;

const firstLine = (text: string) => text.split("\n")[0] ?? text;

/** The stream items that are not news or drafts: how a post did, and what was learned. */
export function FeedRow({ item }: { item: FeedItem }) {
  if (item.kind === "performance" && item.post) return <PerformanceRow post={item.post} time={item.created_at} />;
  if (item.kind === "learned" && item.rule) return <LearnedRow rule={item.rule} />;
  return null;
}

function PerformanceRow({ post, time }: { post: Post; time: string }) {
  const median = useMedianViews();
  const multiple = post.views !== null && median ? post.views / median : null;
  return (
    <div className="perf-row">
      <span className="feed-text perf-text">{firstLine(post.text) || "(media only)"}</span>
      <span className="perf-views">{count(post.views)}<span className="mono"> views</span></span>
      {multiple !== null && multiple >= NOTABLE_MULTIPLE && <span className="multiple-chip">{multiple.toFixed(1)}× your median</span>}
      <time className="mono" dateTime={time}>{relativeTime(time)}</time>
    </div>
  );
}

function LearnedRow({ rule }: { rule: Rule }) {
  const queryClient = useQueryClient();
  const undo = useMutation({
    mutationFn: () => api.updateRule(rule.id, { status: "retired" }),
    onSuccess: () => Promise.all(["rules", "x-feed"].map((queryKey) => queryClient.invalidateQueries({ queryKey: [queryKey] }))),
  });
  return (
    <div className="learned-row">
      <p className="feed-text">{rule.text}</p>
      <span className="mono">from {rule.evidence} {rule.evidence === 1 ? "decision" : "decisions"}</span>
      {rule.status !== "retired" && (
        <button type="button" className="chip-btn" disabled={undo.isPending} onClick={() => undo.mutate()}>
          Undo
        </button>
      )}
    </div>
  );
}
