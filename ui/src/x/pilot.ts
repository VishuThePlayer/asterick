import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { api, isMissingRoute, type Autopilot, type AutopilotChannelName, type AutopilotLimits, type AutopilotMode, type FreshPost } from "../api";
import { useToast } from "../ui/Toast";

/**
 * Everything the UI reads from the safety layer's additions to `/api/autopilot`, in one place. The shapes are the
 * ones in the doc comment at the top of crates/server/src/autopilot.rs. A server without them (the old binary)
 * still works: a channel is then Off or Auto by its switch, and its limits are read-only.
 */

export const MODE_WORD: Record<AutopilotMode, string> = { off: "Off", draft: "Draft", auto: "Auto" };
export const CHANNEL_WORD: Record<AutopilotChannelName, string> = { replies: "Replies", posts: "Posts" };

/** Whether the server knows the three modes. */
export const hasModes = (data: Autopilot) => data.replies.mode !== undefined;

/** The mode in force. The off switch and `enabled = false` in asterick.toml win over the stored mode. */
export function modeOf(data: Autopilot, channel: AutopilotChannelName): AutopilotMode {
  const state = data[channel];
  if (!state.configured || state.off) return "off";
  return state.mode ?? "auto";
}

type Leaf = number | string | boolean | string[] | null | undefined;

/** `get(limits, "replies.per_day")`. */
function get(tree: unknown, path: string | undefined): Leaf {
  if (path === undefined) return undefined;
  let at: unknown = tree;
  for (const key of path.split(".")) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at !== null && typeof at === "object" && !Array.isArray(at) ? undefined : (at as Leaf);
}

/** `{ replies: { per_day: 6 } }` from `[["replies.per_day", 6]]`: the body of `PUT /api/autopilot/limits`. */
export function nest(changes: [string, Leaf][]): AutopilotLimits {
  const out: AutopilotLimits = {};
  for (const [path, value] of changes) {
    const keys = path.split(".");
    let at = out;
    keys.slice(0, -1).forEach((key) => {
      at[key] = (at[key] as AutopilotLimits | undefined) ?? {};
      at = at[key] as AutopilotLimits;
    });
    at[keys[keys.length - 1]!] = value;
  }
  return out;
}

export type LimitGroup = "Caps" | "Gap" | "Hours" | "Kinds" | "Reach";
export type LimitField = {
  /** Where it sits in `limits` and `ceilings`. */
  path: string;
  /** Where asterick.toml's value sits in `settings`, shown read-only by a server that has no `limits`. */
  file?: string;
  group: LimitGroup;
  label: string;
  kind: "int" | "score" | "time" | "kinds";
  /**
   * Which way is looser, so which side the ceiling bounds: a count may not be higher (`most`); a gap, a reach
   * figure or the first send hour may not be lower (`least`).
   */
  bound?: "most" | "least";
  unit?: string;
  /** What it is for, in a few words. */
  hint?: string;
};

/** The reply kinds a writer can produce; Auto sends only the ticked ones, Draft offers all of them. */
export const REPLY_KINDS = ["add", "take", "question", "reaction"] as const;

/**
 * Every limit Setup shows, by the server's own names (`ReplyLimits` and `PostLimits`). The two with no `path` in
 * `limits` are asterick.toml settings the server reports but does not let the UI change.
 */
export const LIMIT_FIELDS: LimitField[] = [
  { path: "replies.per_hour", file: "replies.per_hour", group: "Caps", label: "Replies an hour", kind: "int", bound: "most" },
  { path: "replies.per_day", group: "Caps", label: "Replies a day", kind: "int", bound: "most" },
  { path: "replies.per_author_per_day", group: "Caps", label: "Replies per account a day", kind: "int", bound: "most" },
  { path: "posts.per_day", file: "posts.project_per_day", group: "Caps", label: "Project posts a day", kind: "int", bound: "most" },
  { path: "replies.min_gap_minutes", file: "replies.min_gap_minutes", group: "Gap", label: "Shortest gap between replies", kind: "int", unit: "min", bound: "least" },
  { path: "replies.max_gap_minutes", file: "replies.max_gap_minutes", group: "Gap", label: "Longest gap between replies", kind: "int", unit: "min", hint: "Each gap is picked at random between the two" },
  { path: "posts.gap_minutes", file: "posts.project_gap_minutes", group: "Gap", label: "Gap between project posts", kind: "int", unit: "min", bound: "least" },
  { path: "replies.send_from", file: "replies.window_start", group: "Hours", label: "Replies go out from", kind: "time", bound: "least" },
  { path: "replies.send_until", file: "replies.window_end", group: "Hours", label: "Replies go out until", kind: "time", bound: "most" },
  { path: "file.posts.window_start", file: "posts.window_start", group: "Hours", label: "Posts go out from", kind: "time" },
  { path: "file.posts.window_end", file: "posts.window_end", group: "Hours", label: "Posts go out until", kind: "time" },
  { path: "replies.kinds", group: "Kinds", label: "Kinds of reply", kind: "kinds", hint: "The others still come as drafts" },
  { path: "posts.min_score", group: "Kinds", label: "A post needs a mark of", kind: "score", unit: "of 10", bound: "least" },
  { path: "replies.max_age_minutes", file: "replies.max_age_minutes", group: "Reach", label: "Oldest post Auto replies under", kind: "int", unit: "min", bound: "most" },
  { path: "replies.min_views", file: "replies.min_views", group: "Reach", label: "Post has at least", kind: "int", unit: "views", bound: "least" },
  { path: "replies.min_followers", file: "replies.min_followers", group: "Reach", label: "or its account has", kind: "int", unit: "followers", bound: "least" },
];

export type LimitValue = { field: LimitField; value: Leaf; ceiling: Leaf; /** False when the server only reports it. */ editable: boolean };

/** Each limit the server reports, with its ceiling. Values that only asterick.toml holds are shown read-only. */
export function limitValues(data: Autopilot): LimitValue[] {
  return LIMIT_FIELDS.flatMap((field) => {
    const set = get(data.limits, field.path);
    const value = set ?? get(data.settings, field.file);
    if (value === undefined || value === null) return [];
    return [{ field, value, ceiling: get(data.ceilings, field.path), editable: set !== undefined }];
  });
}

/** His switch for sending any reply that passes, not only to listed accounts; undefined on a server without it. */
export function autoReplyAny(data: Autopilot): boolean | undefined {
  const value = get(data.limits, "replies.auto_reply_any");
  return typeof value === "boolean" ? value : undefined;
}

/** One limit's value now, by its path in `limits`. */
export const limitOf = (data: Autopilot, path: string): Leaf => limitValues(data).find((row) => row.field.path === path)?.value;

/** "3 of 8 today": what went out, the day's limit, and the drafts that wait. Nulls where the server does not say. */
export function todayOf(data: Autopilot, channel: AutopilotChannelName): { sent: number | null; cap: number | null; waiting: number | null } {
  const today = data.today?.[channel];
  const cap = today?.limit ?? limitOf(data, channel === "replies" ? "replies.per_day" : "posts.per_day");
  return { sent: today?.sent ?? null, cap: typeof cap === "number" ? cap : null, waiting: today?.waiting ?? data[channel].waiting ?? null };
}

/**
 * A reply that passed every check and waits for his Send. Draft mode logs it as skipped with a passed `approval`
 * check, so the post's `held` then has no failed check and says it waits for his approval.
 */
export function isReady(post: FreshPost): boolean {
  if (post.options.length === 0 || post.reply || !post.held) return false;
  return (post.held.fail === null || post.held.fail === "approval") && /^wait(s|ing) for your (approval|send)/i.test(post.held.why);
}

const KEYS = [["autopilot"], ["authors"], ["searches"], ["build-in-public"], ["fresh-posts"]];

function useRefreshPilot() {
  const queryClient = useQueryClient();
  return () => Promise.all(KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/**
 * Sets a channel's mode. Draft and Auto switch the channel on and Off is the off switch, all on the server.
 * On a server without modes only Off is sent, to the old switch; Draft and Auto are refused.
 */
export function useSetMode(data: Autopilot | undefined) {
  const toast = useToast();
  const refresh = useRefreshPilot();
  return useMutation({
    mutationFn: async ({ channel, mode }: { channel: AutopilotChannelName; mode: AutopilotMode }) => {
      if (!data) return;
      if (!hasModes(data)) {
        // The old server has no caps or allow-list, so the UI never switches it on. Only Off is allowed.
        if (mode !== "off") throw new Error("Update the server to use modes");
        return api.switchAutopilot(channel, false);
      }
      await api.setAutopilotMode(channel, mode);
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
    onSettled: refresh,
  });
}

/** Stop everything: both channels Off and reading off. On a server without the route, the three old switches. */
export function useStopEverything() {
  const toast = useToast();
  const refresh = useRefreshPilot();
  return useMutation({
    mutationFn: async () => {
      try {
        await api.stopAutopilot();
      } catch (error) {
        if (!isMissingRoute(error)) throw error;
        await Promise.all([api.switchAutopilot("replies", false), api.switchAutopilot("posts", false), api.switchReplyLoop(false)]);
      }
    },
    onSuccess: () => toast.show({ message: "Stopped. Replies and posts are Off and X is not being read.", duration: 6000 }),
    onError: (error) => toast.show({ message: `Could not stop everything: ${error.message}`, tone: "error" }),
    onSettled: refresh,
  });
}

const SEEN_EVERY = 10 * 60_000;

/**
 * Tells the server he is here, on real input only (a pointer press, a key or a scroll) while X Manager is open,
 * and at most once every ten minutes. A tab left on screen while he is away sends nothing. Eighteen hours without
 * it drop Auto to Draft. An older server has no such route; that is fine.
 */
export function useSeenInXManager() {
  useEffect(() => {
    let last = 0;
    const tell = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < SEEN_EVERY) return;
      last = Date.now();
      void api.autopilotSeen().catch(() => undefined);
    };
    const events = ["pointerdown", "keydown", "scroll"] as const;
    events.forEach((name) => window.addEventListener(name, tell, { passive: true, capture: true }));
    return () => events.forEach((name) => window.removeEventListener(name, tell, { capture: true }));
  }, []);
}
