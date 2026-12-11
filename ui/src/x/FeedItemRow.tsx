import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BarChart3, BookOpen } from "lucide-react";

import { api, type FeedItem, type Post, type Rule } from "../api";
import { count } from "../format";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { FeedRow } from "../ui/FeedRow";
import { useMedianViews } from "./hooks";

/** Only worth a mention when a post clearly beat the usual. */
const NOTABLE_MULTIPLE = 1.5;

const firstLine = (text: string) => text.split("\n")[0] ?? text;

/** The stream items that are not news or drafts: how a post did, and what was learned. */
export function FeedItemRow({ item }: { item: FeedItem }) {
  if (item.kind === "performance" && item.post) return <PerformanceRow post={item.post} time={item.created_at} />;
  if (item.kind === "learned" && item.rule) return <LearnedRow rule={item.rule} time={item.created_at} />;
  return null;
}

function PerformanceRow({ post, time }: { post: Post; time: string }) {
  const median = useMedianViews();
  const multiple = post.views !== null && median ? post.views / median : null;
  return (
    <FeedRow
      leading={<BarChart3 aria-hidden="true" />}
      title={firstLine(post.text) || "(media only)"}
      time={time}
      meta={
        <>
          <span>{count(post.views)} views</span>
          {multiple !== null && multiple >= NOTABLE_MULTIPLE && <Chip tone="accent-soft">{multiple.toFixed(1)}× your median</Chip>}
        </>
      }
    />
  );
}

function LearnedRow({ rule, time }: { rule: Rule; time: string }) {
  const queryClient = useQueryClient();
  const undo = useMutation({
    mutationFn: () => api.updateRule(rule.id, { status: "archived" }),
    onSuccess: () => Promise.all(["rules", "x-feed"].map((queryKey) => queryClient.invalidateQueries({ queryKey: [queryKey] }))),
  });
  return (
    <FeedRow
      leading={<BookOpen aria-hidden="true" />}
      title={rule.text}
      time={time}
      meta={`Learned from ${rule.evidence} ${rule.evidence === 1 ? "decision" : "decisions"}`}
      actions={
        rule.status !== "archived" && (
          <Button size="sm" variant="ghost" loading={undo.isPending} onClick={() => undo.mutate()}>
            Undo
          </Button>
        )
      }
    />
  );
}
