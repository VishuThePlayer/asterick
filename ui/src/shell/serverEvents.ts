import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";

import type { FeedKind, Gate } from "../api";

const QUERIES_BY_KIND: Record<FeedKind, string[][]> = {
  news: [["stories"]],
  draft: [["drafts"]],
  performance: [["my-posts"]],
  learned: [["rules"]],
};

const isFeedKind = (kind: unknown): kind is FeedKind => typeof kind === "string" && kind in QUERIES_BY_KIND;

// The GPU queue changes often and several screens read it, so it lives outside React's tree.
let gate: Gate | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The model's queue as the server last announced it; null until the first announcement. */
export function useGate(): Gate | null {
  return useSyncExternalStore(subscribe, () => gate);
}

type ServerEvent = { type?: string; kind?: unknown } & Partial<Gate>;

/**
 * Keeps every screen current from the server's event stream: new feed items, draft and post changes,
 * learning runs and the GPU queue. A server without /api/events just never fires.
 */
export function useServerEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onmessage = (message: MessageEvent<string>) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(message.data) as ServerEvent;
      } catch {
        return;
      }
      if (event.type === "gate") {
        gate = { running: event.running ?? null, cooling_until: event.cooling_until ?? null, waiting: event.waiting ?? [] };
        listeners.forEach((listener) => listener());
        void queryClient.invalidateQueries({ queryKey: ["learning-sync"] });
      } else if (event.type === "drafts") {
        for (const queryKey of [["drafts"], ["my-posts"], ["x-feed"]]) void queryClient.invalidateQueries({ queryKey });
      } else if (event.type === "learning") {
        for (const queryKey of [["learning-sync"], ["rules"]]) void queryClient.invalidateQueries({ queryKey });
      } else {
        const related = isFeedKind(event.kind) ? QUERIES_BY_KIND[event.kind] : [];
        for (const queryKey of [["x-feed"], ...related]) void queryClient.invalidateQueries({ queryKey });
      }
    };
    return () => source.close();
  }, [queryClient]);
}
