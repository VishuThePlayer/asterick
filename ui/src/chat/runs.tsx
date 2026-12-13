import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { sendMessage, type ChatChoice } from "../api";
import { applyEvent, type Part } from "./turns";

export type Live = { user: string; parts: Part[]; error: string | null };

/** How the last reply of a session went; kept only while the page is open. */
export type ReplyStats = { tokensPerSecond: number | null; seconds: number; served: Served | null };

/** The model that answered, as the server's `served` event names it. */
export type Served = { model: string; tools: boolean };

type RunsValue = {
  /** In-flight runs by session id; a finished run is dropped once the stored log has reloaded. */
  live: Record<number, Live>;
  stats: Record<number, ReplyStats>;
  /** `choice`, when given, is saved on the session with the message. */
  ask: (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">) => Promise<void>;
  stop: (session: number) => void;
};

const RunsContext = createContext<RunsValue | null>(null);

export function useRuns(): RunsValue {
  const value = useContext(RunsContext);
  if (!value) throw new Error("useRuns must be used inside <RunsProvider>");
  return value;
}

/** Owns streaming runs above the router, so a run keeps going while the user changes screens. */
export function RunsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [live, setLive] = useState<Record<number, Live>>({});
  const [stats, setStats] = useState<Record<number, ReplyStats>>({});
  const aborts = useRef(new Map<number, AbortController>());

  const update = useCallback((session: number, change: (run: Live) => Live) => {
    setLive((runs) => (runs[session] ? { ...runs, [session]: change(runs[session]) } : runs));
  }, []);

  const ask = useCallback(
    async (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">) => {
      const controller = new AbortController();
      aborts.current.set(session, controller);
      const started = Date.now();
      setLive((runs) => ({ ...runs, [session]: { user: text, parts: [], error: null } }));
      setStats(({ [session]: _previous, ...rest }) => rest);
      let served: Served | null = null;
      try {
        for await (const event of sendMessage(session, text, controller.signal, choice)) {
          if (event.type === "served") served = { model: event.model, tools: event.tools };
          if (event.type === "finished") {
            const seconds = Math.round((Date.now() - started) / 1000);
            setStats((all) => ({ ...all, [session]: { tokensPerSecond: event.tokens_per_second ?? null, seconds, served } }));
          }
          update(session, (run) =>
            event.type === "error" ? { ...run, error: event.message } : { ...run, parts: applyEvent(run.parts, event) },
          );
        }
      } catch (error) {
        if (!controller.signal.aborted) update(session, (run) => ({ ...run, error: error instanceof Error ? error.message : String(error) }));
      } finally {
        aborts.current.delete(session);
        // The server log is the source of truth; tools may also have changed drafts and the feed.
        await Promise.all(
          [["messages", session], ["sessions"], ["drafts"], ["x-feed"], ["chat-choice", session], ["chat-models"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        );
        // Keep a failed run visible; a finished one is now in the reloaded transcript.
        setLive((runs) => {
          if (runs[session]?.error) return runs;
          const { [session]: _finished, ...rest } = runs;
          return rest;
        });
      }
    },
    [queryClient, update],
  );

  const stop = useCallback((session: number) => aborts.current.get(session)?.abort(), []);

  const value = useMemo(() => ({ live, stats, ask, stop }), [live, stats, ask, stop]);
  return <RunsContext.Provider value={value}>{children}</RunsContext.Provider>;
}
