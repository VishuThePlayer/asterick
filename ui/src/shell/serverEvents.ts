import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";

import { api, type FeedKind, type Gate, type TaskNotice } from "../api";
import { useToast } from "../ui/Toast";
import { liveEventSource } from "./eventSource";
import { onTaskEvent } from "./taskEvents";
import { resetTasks } from "./tasks";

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

// Chats that start a run, for the page showing one to attach to a run it did not start.
const runStarts = new Set<(session: number) => void>();

// Chats with a run going anywhere, as the server's run notices say, so a delete can be refused before it is sent.
let running = new Set<number>();
const runningListeners = new Set<() => void>();
const subscribeRunning = (listener: () => void) => {
  runningListeners.add(listener);
  return () => void runningListeners.delete(listener);
};
const runEnds = new Set<(session: number) => void>();

/** The chats with a run going, from this tab or any other. */
export function useRunningChats(): ReadonlySet<number> {
  return useSyncExternalStore(subscribeRunning, () => running);
}

/** Resolves when the run on `session` ends anywhere, or after `ms`. */
export function runEnded(session: number, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      runEnds.delete(listener);
      window.clearTimeout(timer);
      resolve();
    };
    const listener = (ended: number) => ended === session && done();
    const timer = window.setTimeout(done, ms);
    runEnds.add(listener);
  });
}

/** Calls `listener` with the session each time a chat run starts anywhere: another tab, the API. */
export function onRunStarted(listener: (session: number) => void): () => void {
  runStarts.add(listener);
  return () => void runStarts.delete(listener);
}

type ServerEvent = { type?: string; kind?: unknown } & Partial<Gate> & Partial<TaskNotice>;

/** `run`: a chat run started or ended on `session`. */
type RunNotice = { session: number; running: boolean };

/**
 * Keeps every screen current from the server's event stream: new feed items, draft and post changes,
 * learning runs, the GPU queue and the tasks being worked on. A server without /api/events just never fires.
 */
export function useServerEvents() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  // Read when an event arrives, so a new toast or route function does not reconnect the stream.
  const latest = useRef({ toast, navigate });
  latest.current = { toast, navigate };
  useEffect(() => {
    // Changes made while the stream was down were missed, so every connection starts from what is open now.
    // A reconnect (server restart, sleep, a frozen tab) also reloads every screen's data.
    let opened = false;
    return liveEventSource("/api/events", (source) => {
      source.onopen = () => {
        void api.activeTasks().then(resetTasks, () => undefined);
        if (opened) void queryClient.invalidateQueries();
        opened = true;
      };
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
        } else if (event.type === "task") {
          onTaskEvent(event as TaskNotice, { queryClient, toast: latest.current.toast, open: (path) => void latest.current.navigate(path) });
        } else if (event.type === "drafts") {
          for (const queryKey of [["drafts"], ["my-posts"], ["x-feed"], ["fresh-posts"]]) void queryClient.invalidateQueries({ queryKey });
        } else if (event.type === "run") {
          const notice = event as unknown as RunNotice;
          running = new Set(running);
          if (notice.running) running.add(notice.session);
          else running.delete(notice.session);
          runningListeners.forEach((listener) => listener());
          if (notice.running) runStarts.forEach((listener) => listener(notice.session));
          else {
            runEnds.forEach((listener) => listener(notice.session));
            void queryClient.invalidateQueries({ queryKey: ["sessions"] });
          }
        } else if (event.type === "session") {
          // A chat trashed, restored or purged anywhere: its open page switches to that state at once.
          const notice = event as unknown as { session: number };
          for (const queryKey of [["messages", notice.session], ["sessions"], ["trash"]]) void queryClient.invalidateQueries({ queryKey });
        } else if (event.type === "processes") {
          // A process started, stopped or found ended, in any tab or on the phone: the chat's list reloads.
          const notice = event as unknown as { session: number };
          void queryClient.invalidateQueries({ queryKey: ["chat-processes", notice.session] });
        } else if (event.type === "routing_changed") {
          // Another tab, the phone's show session or an undo changed the routes: every view of them reloads.
          for (const queryKey of [["routing"], ["routing-suggestions"], ["routing-history"], ["provider-usage"], ["chat-models"]]) void queryClient.invalidateQueries({ queryKey });
        } else if (event.type === "learning") {
          for (const queryKey of [["learning-sync"], ["rules"]]) void queryClient.invalidateQueries({ queryKey });
        } else {
          const related = isFeedKind(event.kind) ? QUERIES_BY_KIND[event.kind] : [];
          for (const queryKey of [["x-feed"], ...related]) void queryClient.invalidateQueries({ queryKey });
        }
      };
    });
  }, [queryClient]);
}
