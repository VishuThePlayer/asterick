import { Link } from "react-router";

import type { Autopilot, AutopilotChannel } from "../api";
import { isLate, timeToLate } from "./fresh";
import { useAutopilot, useFreshPosts, useNow, useReviewCount } from "./hooks";

const state = (channel: AutopilotChannel) => (channel.configured && !channel.off ? "on" : "off");

/** "Autopilot: replies on, posts off", or why it paused. */
function autopilotText(autopilot: Autopilot): { text: string; paused: boolean } {
  const paused = [autopilot.replies, autopilot.posts].find((channel) => channel.paused);
  if (paused) return { text: `Autopilot ${paused.channel} paused: ${paused.paused}`, paused: true };
  return { text: `Autopilot: replies ${state(autopilot.replies)}, posts ${state(autopilot.posts)}`, paused: false };
}

/** One line under the tabs: fresh posts and the next to close, posts only he can settle, the autopilot. Each part opens its tab. */
export function StatusLine() {
  const now = useNow(30_000);
  const fresh = (useFreshPosts().data ?? []).filter((post) => !isLate(post, now));
  const waiting = useReviewCount();
  const autopilot = useAutopilot().data;
  const next = Math.min(...fresh.map((post) => timeToLate(post, now)));
  const pilot = autopilot && autopilotText(autopilot);

  return (
    <div className="stat-strip" role="group" aria-label="X Manager now">
      <Link to="/x" className="stat-item">
        {fresh.length === 0 ? "Nothing fresh" : `${fresh.length} fresh, next closes in ${Math.max(1, Math.round(next / 60_000))} min`}
      </Link>
      {waiting !== null && waiting > 0 && (
        <Link to="/x" className="stat-item attention">
          {waiting === 1 ? "1 post on X needs you" : `${waiting} posts on X need you`}
        </Link>
      )}
      {pilot && (
        <Link to="/x/automation" className={pilot.paused ? "stat-item attention" : "stat-item"}>
          {pilot.text}
        </Link>
      )}
    </div>
  );
}
