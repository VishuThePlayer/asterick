import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { api, isMissingRoute, type Autopilot, type AutopilotChannelName, type AutopilotLimits, type AutopilotMode, type FreshPost } from "../api";
import { useToast } from "../ui/Toast";

/**
 * Everything the UI reads from the safety layer's additions to `/api/autopilot`, in one place. A server without
 * them (the old binary) still works: a channel is then Off or Auto by its switch, and its limits are read-only.
 */

export const MODE_WORD: Record<AutopilotMode, string> = { off: "Off", draft: "Draft", auto: "Auto" };
export const CHANNEL_WORD: Record<AutopilotChannelName, string> = { replies: "Replies", posts: "Posts" };

/** Whether the server knows the three modes. */
export const hasModes = (data: Autopilot) => data.mode !== undefined;

/** The mode in force. The off switch and `enabled = false` in asterick.toml win over the stored mode. */
export function modeOf(data: Autopilot, channel: AutopilotChannelName): AutopilotMode {
  const state = data[channel];
  if (!state.configured || state.off) return "off";
  return data.mode?.[channel] ?? "auto";
}

type Leaf = number | string | boolean | string[] | null | undefined;

/** `get(limits, "replies.per_day")`. */
function get(tree: unknown, path: string): Leaf {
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
  /** Where it sits in `limits`, `ceilings` and, for what the old server already had, `settings`. */
  path: string;
  group: LimitGroup;
  label: string;
  kind: "int" | "time" | "kinds";
  unit?: string;
  /** What it is for, in a few words. */
  hint?: string;
};

/** The reply kinds a writer can produce; Auto sends only the ticked ones, Draft offers all of them. */
export const REPLY_KINDS = ["add", "take", "question", "reaction"] as const;

/** Every limit Setup shows. One whose path the server does not send is left out; rename a path here if the server's differs. */
export const LIMIT_FIELDS: LimitField[] = [
  { path: "replies.per_hour", group: "Caps", label: "Replies an hour", kind: "int" },
  { path: "replies.per_day", group: "Caps", label: "Replies a day", kind: "int" },
  { path: "replies.per_author_per_day", group: "Caps", label: "Per account a day", kind: "int", hint: "Auto only" },
  { path: "posts.project_per_day", group: "Caps", label: "Project posts a day", kind: "int" },
  { path: "replies.min_gap_minutes", group: "Gap", label: "Shortest gap between replies", kind: "int", unit: "min" },
  { path: "replies.max_gap_minutes", group: "Gap", label: "Longest gap between replies", kind: "int", unit: "min", hint: "Each gap is picked at random between the two" },
  { path: "posts.project_gap_minutes", group: "Gap", label: "Gap between project posts", kind: "int", unit: "min" },
  { path: "replies.window_start", group: "Hours", label: "Replies go out from", kind: "time" },
  { path: "replies.window_end", group: "Hours", label: "Replies go out until", kind: "time" },
  { path: "posts.window_start", group: "Hours", label: "Posts go out from", kind: "time" },
  { path: "posts.window_end", group: "Hours", label: "Posts go out until", kind: "time" },
  { path: "reading.window_start", group: "Hours", label: "X is read from", kind: "time" },
  { path: "reading.window_end", group: "Hours", label: "X is read until", kind: "time" },
  { path: "replies.auto_kinds", group: "Kinds", label: "Kinds Auto may send", kind: "kinds", hint: "The others still come as drafts" },
  { path: "replies.max_age_minutes", group: "Reach", label: "Oldest post Auto replies under", kind: "int", unit: "min" },
  { path: "replies.draft_max_age_minutes", group: "Reach", label: "Oldest post a draft is written for", kind: "int", unit: "min" },
  { path: "replies.min_views", group: "Reach", label: "Post has at least", kind: "int", unit: "views" },
  { path: "replies.min_followers", group: "Reach", label: "or its account has", kind: "int", unit: "followers" },
];

export type LimitValue = { field: LimitField; value: Leaf; ceiling: Leaf; /** False when the server only reports it. */ editable: boolean };

/** Each limit the server reports, with its ceiling. Values the old server keeps in `settings` are shown read-only. */
export function limitValues(data: Autopilot): LimitValue[] {
  return LIMIT_FIELDS.flatMap((field) => {
    const set = get(data.limits, field.path);
    const value = set ?? get(data.settings, field.path);
    if (value === undefined || value === null) return [];
    return [{ field, value, ceiling: get(data.ceilings, field.path), editable: set !== undefined }];
  });
}

/** "3 of 8 today": what went out, and the day's cap. Nulls where the server does not say. */
export function todayOf(data: Autopilot, channel: AutopilotChannelName): { sent: number | null; cap: number | null; drafts: number | null } {
  const today = data.today?.[channel];
  const capPath = channel === "replies" ? "replies.per_day" : "posts.project_per_day";
  const cap = today?.cap ?? get(data.limits, capPath) ?? get(data.settings, capPath);
  return { sent: today?.sent ?? null, cap: typeof cap === "number" ? cap : null, drafts: today?.drafts ?? null };
}

/** A reply that passed every check and waits for his Send (Draft mode logs it as skipped with an `approval` check). */
export const isReady = (post: FreshPost) => post.options.length > 0 && !post.reply && (post.ready ?? post.held?.fail === "approval");

const KEYS = [["autopilot"], ["authors"], ["searches"], ["build-in-public"], ["fresh-posts"]];

function useRefreshPilot() {
  const queryClient = useQueryClient();
  return () => Promise.all(KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/** Sets a channel's mode. On a server without modes, Off and Auto fall back to the old switch. */
export function useSetMode(data: Autopilot | undefined) {
  const toast = useToast();
  const refresh = useRefreshPilot();
  return useMutation({
    mutationFn: async ({ channel, mode }: { channel: AutopilotChannelName; mode: AutopilotMode }) => {
      if (!data) return;
      if (!hasModes(data)) {
        if (mode === "draft") throw new Error("This server has no Draft mode yet. It comes with the new build.");
        return api.switchAutopilot(channel, mode === "auto");
      }
      await api.setAutopilotMode(channel, mode);
      // The off switch wins over the mode, so leaving Off also means turning the switch back on.
      if (mode !== "off" && data[channel].off) await api.switchAutopilot(channel, true);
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

/** Tells the server he is here, once per visit. An older server has no such route; that is fine. */
export function useSeenInXManager() {
  useEffect(() => {
    void api.autopilotSeen().catch(() => undefined);
  }, []);
}
