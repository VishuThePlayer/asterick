import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { api, type Draft, type FeedKind } from "../api";
import { median } from "../format";
import { useToast } from "../ui/Toast";

export const isOpenDraft = (draft: Draft) => draft.status === "proposed" || draft.status === "approved";

export function useDrafts() {
  return useQuery({ queryKey: ["drafts"], queryFn: api.drafts });
}

/** Drafts still waiting for a decision or a post. */
export function useWaitingCount(): number {
  return useDrafts().data?.filter(isOpenDraft).length ?? 0;
}

/** Style rules and the candidates the manager has noticed. */
export function useRules() {
  return useQuery({ queryKey: ["rules"], queryFn: api.rules });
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
export function useEngineRun<TVariables = void>(run: (variables: TVariables) => Promise<{ skipped: string | null } | null>) {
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

const QUERIES_BY_KIND: Record<FeedKind, string[][]> = {
  news: [["stories"]],
  draft: [["drafts"]],
  performance: [["my-posts"]],
  learned: [["rules"]],
};

const isFeedKind = (kind: unknown): kind is FeedKind => typeof kind === "string" && kind in QUERIES_BY_KIND;

/** Refreshes the feed whenever the server adds an item. A server without /api/events just never fires. */
export function useFeedEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onmessage = (message: MessageEvent<string>) => {
      let kind: unknown;
      try {
        kind = (JSON.parse(message.data) as { kind?: unknown }).kind;
      } catch {
        return;
      }
      const related = isFeedKind(kind) ? QUERIES_BY_KIND[kind] : [];
      for (const queryKey of [["x-feed"], ...related]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    };
    return () => source.close();
  }, [queryClient]);
}
