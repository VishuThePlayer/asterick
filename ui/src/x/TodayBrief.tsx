import { StatStrip } from "../ui/StatStrip";
import { count, relativeTime } from "../format";
import { useMyPosts, useWaitingCount } from "./hooks";

/** What is waiting, how the last post did, and the follower count. */
export function TodayBrief() {
  const waiting = useWaitingCount();
  const posts = useMyPosts();
  const newest = posts.data?.[0];
  const followers = posts.data?.find((post) => post.followers !== null)?.followers ?? null;

  return (
    <StatStrip
      label="Today"
      items={[
        { value: waiting, label: waiting === 1 ? "draft waiting" : "drafts waiting", to: "/x/queue" },
        { value: count(newest?.views ?? null), label: `views on your last post${newest?.created_at ? ` · ${relativeTime(newest.created_at)}` : ""}` },
        { value: count(followers), label: "followers" },
      ]}
    />
  );
}
