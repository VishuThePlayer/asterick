import { StatStrip } from "../ui/StatStrip";
import { count, relativeTime } from "../format";
import { useMyPosts, useReviewCount } from "./hooks";

/** Stories to review, how the last post did, and the follower count. */
export function TodayBrief() {
  const waiting = useReviewCount();
  const posts = useMyPosts();
  const newest = posts.data?.find((post) => !post.is_reply);
  const followers = posts.data?.find((post) => post.followers !== null)?.followers ?? null;

  return (
    <StatStrip
      label="Today"
      items={[
        { value: waiting ?? "–", label: waiting === 1 ? "story to review" : "stories to review", to: "/x/queue" },
        { value: count(newest?.views ?? null), label: `views on your last post${newest?.created_at ? ` · ${relativeTime(newest.created_at)}` : ""}` },
        { value: count(followers), label: "followers" },
      ]}
    />
  );
}
