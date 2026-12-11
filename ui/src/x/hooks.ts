import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api } from "../api";
import { median } from "../format";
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
export function useQueue() {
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

const ENGINE_KEY = ["engine"];
const REFRESH_AFTER_RUN = ["drafts", "stories", "x-feed"];

/**
 * Options shared by every mutation that starts an engine run, so any of them shows up as "drafting".
 * A story the engine skipped is reported as a toast; a failure stays until dismissed.
 */
export function useEngineRun<TVariables = void, TReport extends { skipped: string | null } = { skipped: string | null }>(
  run: (variables: TVariables) => Promise<TReport | null>,
) {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationKey: ENGINE_KEY,
    mutationFn: run,
    onSuccess: (report) => {
      if (report?.skipped) toast.show({ message: report.skipped });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
    onSettled: () => Promise.all(REFRESH_AFTER_RUN.map((queryKey) => queryClient.invalidateQueries({ queryKey: [queryKey] }))),
  });
}

/** Drafts the next story. */
export function useDraftNext() {
  return useEngineRun(api.draftNext);
}

/** True while any engine run is in flight, wherever it was started. */
export function useEngineRunning(): boolean {
  return useIsMutating({ mutationKey: ENGINE_KEY }) > 0;
}

