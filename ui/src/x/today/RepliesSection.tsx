import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Link } from "react-router";

import { api } from "../../api";
import { EmptyState } from "../../ui/EmptyState";
import { cardItem } from "../../ui/motion";
import { SkeletonList } from "../../ui/Skeleton";
import { ChannelCard } from "../ChannelCard";
import { byPriority } from "../fresh";
import { useAutopilot, useFreshPosts, useMe, useNow } from "../hooks";
import { isReady, limitValues, modeOf } from "../pilot";
import { ReplyItem } from "../ReplyItem";
import { useTargetTriage } from "../useTargetTriage";
import { PasteLink } from "./PasteLink";
import { ReadyReply } from "./ReadyReply";

const SENT = new Set(["sending", "sent", "posted", "unverified"]);
/** Draft mode stops writing while this many drafts wait. */
const DRAFTS_WAITING_MAX = 5;

/** Replies that went out today, counted from the log, for a server that does not count them itself. */
function useSentToday(enabled: boolean): number | null {
  const feed = useQuery({ queryKey: ["autopilot-feed"], queryFn: api.autopilotFeed, refetchInterval: 30_000, enabled });
  if (!feed.data) return null;
  const today = new Date().toDateString();
  return feed.data.filter((item) => item.row.channel === "replies" && SENT.has(item.row.status) && new Date(item.row.acted_at).toDateString() === today).length;
}

/** The Replies mode and count; the drafts that passed every check, ready to send; the other fresh posts; any post by its link. */
export function RepliesSection() {
  const fresh = useFreshPosts();
  const autopilot = useAutopilot().data;
  const triage = useTargetTriage();
  const me = useMe();
  const now = useNow();
  // The order moves once a minute, so a row does not jump under the pointer.
  const minute = useNow(60_000);
  const sentToday = useSentToday(autopilot !== undefined && autopilot.today?.replies?.sent === undefined);
  const targets = byPriority(
    (fresh.data ?? []).filter((post) => !triage.isHeld(post) && (post.reply || new Date(post.expires_at).getTime() > now)),
    minute,
  );
  const ready = targets.filter(isReady);
  const others = targets.filter((post) => !isReady(post));
  const mode = autopilot ? modeOf(autopilot, "replies") : null;

  return (
    <section className="x-section" aria-labelledby="today-replies">
      <div className="x-section-head">
        <h2 id="today-replies" className="section-title">
          Replies
        </h2>
        {fresh.data && (
          <span className="mono">
            {ready.length} ready · {others.length} other fresh {others.length === 1 ? "post" : "posts"}
          </span>
        )}
      </div>

      <ChannelCard channel="replies" sentFallback={sentToday}>
        {(data) => {
          const limit = (path: string) => limitValues(data).find((row) => row.field.path === path)?.value;
          return (
            <>
              <span>
                At most <strong>{String(limit("replies.per_hour") ?? "–")} an hour</strong>
              </span>
              <span>
                {String(limit("replies.window_start") ?? "")} to {String(limit("replies.window_end") ?? "")}
              </span>
              <Link className="link" to="/x/setup#automation">
                Limits
              </Link>
              <Link className="link" to="/x/setup#accounts">
                Who gets Auto
              </Link>
            </>
          );
        }}
      </ChannelCard>

      {fresh.isLoading && <SkeletonList rows={2} height={180} />}
      {fresh.error && (
        <p className="error" role="alert">
          Fresh posts could not load: {fresh.error.message}
        </p>
      )}

      {ready.length > 0 && (
        <div className="x-sub">
          <h3 className="x-sub-title">
            Ready to send <span className="mono">passed every check</span>
            {ready.length >= DRAFTS_WAITING_MAX && <span className="mono attention-text">{ready.length} waiting: no new draft is written until you clear some</span>}
          </h3>
          <ul className="ready-grid">
            <AnimatePresence initial={false}>
              {ready.map((post) => (
                <motion.li key={post.id} layout variants={cardItem} initial="hidden" animate="shown" exit="gone">
                  <ReadyReply post={post} now={now} onDismiss={triage.dismiss} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </div>
      )}

      {others.length > 0 && (
        <div className="x-sub">
          <h3 className="x-sub-title">
            Other fresh posts <span className="mono">no draft passed, or none written</span>
          </h3>
          <ul className="sg-list sg-grid">
            {others.map((post) => (
              <ReplyItem key={post.id} post={post} me={me} now={now} onDismiss={triage.dismiss} />
            ))}
          </ul>
        </div>
      )}

      {fresh.data && targets.length === 0 && (
        <EmptyState title="No fresh post to reply under">
          {mode === "off"
            ? "Replies are Off. Watched accounts and searches still bring fresh posts here while reading is on; paste a link to reply under any post."
            : "Posts from watched accounts and searches show here while they are under two hours old."}
        </EmptyState>
      )}

      <PasteLink />
    </section>
  );
}
