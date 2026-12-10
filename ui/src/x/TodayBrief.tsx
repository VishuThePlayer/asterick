import { Link } from "react-router";

import { count, relativeTime } from "../format";
import { useMyPosts, useServiceStatus, useWaitingCount } from "./hooks";

/** The 44px strip under the tabs: what is waiting, how the last post did, followers, and whether the services are up. */
export function TodayBrief() {
  const waiting = useWaitingCount();
  const posts = useMyPosts();
  const status = useServiceStatus();
  const newest = posts.data?.[0];
  const followers = posts.data?.find((post) => post.followers !== null)?.followers ?? null;

  return (
    <div className="today-strip" role="group" aria-label="Today">
      <Link to="/x/queue" className="strip-item">
        <b className="mono">{waiting}</b> {waiting === 1 ? "draft" : "drafts"} waiting
      </Link>
      <span className="strip-item">
        Last post <b className="mono">{count(newest?.views ?? null)}</b> views
        {newest?.created_at && <span className="mono"> · {relativeTime(newest.created_at)}</span>}
      </span>
      <span className="strip-item">
        <b className="mono">{count(followers)}</b> followers
      </span>
      <span className="strip-status">
        <StatusDot label="Bridge" up={status.data?.bridge ?? false} />
        <StatusDot label="Model" up={status.data?.model ?? false} />
      </span>
    </div>
  );
}

function StatusDot({ label, up }: { label: string; up: boolean }) {
  return (
    <span className="status-dot" role="img" aria-label={`${label} ${up ? "connected" : "not connected"}`} title={`${label} ${up ? "connected" : "not connected"}`}>
      <i data-up={up} aria-hidden="true" />
      {label}
    </span>
  );
}
