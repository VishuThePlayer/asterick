import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api, type Queued } from "../api";
import { median } from "../format";
import { useTasksRunning } from "../shell/tasks";
import { useToast } from "../ui/Toast";
import { buildQueue } from "./stories";

/** How often drafts are fetched again while a post is being looked for, in case an event was missed. */
const POSTING_POLL_MS = 5000;

export function useDrafts() {
  return useQuery({
    queryKey: ["drafts"],
    queryFn: api.drafts,
    refetchInterval: (query) => (query.state.data?.some((draft) => draft.stage === "posting") ? POSTING_POLL_MS : false),
  });
}

/** The Queue's contents: stories to review, and the posts on X. Null while the drafts load. */
function useQueue() {
  const { data } = useDrafts();
  return data ? buildQueue(data) : null;
}

/** What the badges and the strip count: stories to review, plus posts only the user can settle. Null while loading. */
export function useReviewCount(): number | null {
  const queue = useQueue();
  return queue ? queue.stories.length + queue.needsUser : null;
}

/** The current time, refreshed every `everyMs`, for countdowns. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** Style rules and the candidates the manager has noticed. */
export function useRules() {
  return useQuery({ queryKey: ["rules"], queryFn: api.rules });
}

export function useReport() {
  return useQuery({ queryKey: ["x-report"], queryFn: api.xReport });
}

/** Posts under 2 hours old on watched accounts; fetched again every minute as the loop finds more. */
export function useFreshPosts() {
  return useQuery({ queryKey: ["fresh-posts"], queryFn: api.freshPosts, refetchInterval: 60_000 });
}

/** What the autopilot scheduled and replied to, and its switches; fetched again every 30 seconds. */
export function useAutopilot() {
  return useQuery({ queryKey: ["autopilot"], queryFn: api.autopilot, refetchInterval: 30_000 });
}

export function useAuthors() {
  return useQuery({ queryKey: ["authors"], queryFn: api.authors, refetchInterval: 60_000 });
}

export function useMyPosts() {
  return useQuery({ queryKey: ["my-posts"], queryFn: api.myPosts });
}

/** Median views across the user's tracked posts, or null until there are any. */
export function useMedianViews(): number | null {
  const posts = useMyPosts().data ?? [];
  return median(posts.flatMap((post) => (post.views === null ? [] : [post.views])));
}

/** Whether the model and the browser bridge are reachable; checked again every half minute. */
export function useServiceStatus() {
  return useQuery({ queryKey: ["status"], queryFn: api.status, refetchInterval: 30_000 });
}

/** The X Manager session id, or null while the server has none to offer. */
export function useXSession(): number | null {
  return useQuery({ queryKey: ["x-session"], queryFn: api.xSession, staleTime: Infinity }).data ?? null;
}

/** The task kinds that draft posts; "engine." stands for every kind that starts with it. */
const ENGINE_KINDS = ["engine.", "reply.quote"];

/**
 * Starts an engine run: the server queues it and answers at once, and the run's progress, result and any
 * failure arrive as task events. A rejected request stays until dismissed.
 */
export function useEngineRun<TVariables = void>(run: (variables: TVariables) => Promise<Queued>) {
  const toast = useToast();
  return useMutation({
    mutationFn: run,
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
}

/** Drafts the next story. */
export function useDraftNext() {
  return useEngineRun(api.draftNext);
}

/** True while any engine run is queued or running, wherever it was started. */
export function useEngineRunning(): boolean {
  return useTasksRunning(ENGINE_KINDS);
}

