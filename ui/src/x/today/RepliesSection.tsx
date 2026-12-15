import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { Link } from "react-router";

import { api } from "../../api";
import { EmptyState } from "../../ui/EmptyState";
import { motionTokens } from "../../kit/arc/motion-tokens";
import { listItem, stagger } from "../../ui/motion";
import { SkeletonList } from "../../ui/Skeleton";
import { DecisionList } from "../../kit/affect/DecisionInbox";
import { AUTO_ANY_NOTE } from "../cardNotice";
import { ChannelCard } from "../ChannelCard";
import { byPriority } from "../fresh";
import { useAutopilot, useFreshPosts, useMe, useNow } from "../hooks";
import { autoReplyAny, isReady, limitOf, modeOf } from "../pilot";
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
export function RepliesSection({ paste = true }: { paste?: boolean }) {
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
  const waiting = autopilot?.today?.replies?.waiting ?? autopilot?.replies.waiting ?? ready.length;
  const reduced = useReducedMotion();
  // The first cards to arrive stagger in; after that a card enters on its own.
  const firstLoad = useRef(true);
  useEffect(() => {
    if (ready.length > 0) firstLoad.current = false;
  });

  return (
    <section className="x-section" aria-labelledby="today-replies">
      <ChannelCard channel="replies" title="Replies" titleId="today-replies" sentFallback={sentToday}>
        {(data) => (
          <>
            <span>
              At most {String(limitOf(data, "replies.per_hour") ?? "–")} an hour, {String(limitOf(data, "replies.send_from") ?? "")} to {String(limitOf(data, "replies.send_until") ?? "")}
            </span>
            <Link className="link" to="/x/setup#automation">
              Limits
            </Link>
            <Link className="link" to="/x/setup#accounts" title={autoReplyAny(data) === true ? AUTO_ANY_NOTE : undefined}>
              {autoReplyAny(data) === true ? "Who gets Auto (no effect: any reply that passes)" : "Who gets Auto"}
            </Link>
          </>
        )}
      </ChannelCard>

      {fresh.isLoading && <SkeletonList rows={3} height={40} />}
      {fresh.error && (
        <p className="error" role="alert">
          Fresh posts could not load: {fresh.error.message}
        </p>
      )}

      {ready.length > 0 && (
        <div className="x-sub">
          <h3 className="x-sub-title">
            Ready to send
            <span className="x-sub-note">{ready.length === 1 ? "1 reply passed every check" : `${ready.length} replies passed every check`}</span>
            {waiting >= DRAFTS_WAITING_MAX && <span className="x-sub-note attention-text">{waiting} are waiting, so no new draft is written until you clear some</span>}
          </h3>
          <ul className="ready-grid">
            <AnimatePresence>
              {ready.map((post, index) => (
                <motion.li
                  key={post.id}
                  layout={reduced ? false : "position"}
                  variants={listItem}
                  custom={firstLoad.current ? stagger(index) : 0}
                  initial={reduced ? false : "hidden"}
                  animate="shown"
                  exit="gone"
                  transition={{ layout: motionTokens.spring.smooth }}
                >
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
            Other fresh posts
            <span className="x-sub-note">no reply is ready for these</span>
          </h3>
          <DecisionList label="Fresh posts with no reply ready">
            {others.map((post) => (
              <ReplyItem key={post.id} post={post} me={me} now={now} onDismiss={triage.dismiss} />
            ))}
          </DecisionList>
        </div>
      )}

      {fresh.data && targets.length === 0 && (
        <EmptyState title="No fresh post to reply under">
          {mode === "off"
            ? "Replies are Off. Watched accounts and searches still bring fresh posts here while reading is on; paste a link to reply under any post."
            : "Posts from watched accounts and searches show here while they are under two hours old."}
        </EmptyState>
      )}

      {paste && <PasteLink />}
    </section>
  );
}
