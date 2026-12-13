import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { continueReply, sendMessage, type AgentEvent, type ChatChoice } from "../api";
import { applyEvent, type Part, type ReplyStats, type Served } from "./turns";

export type { ReplyStats, Served } from "./turns";

/**
 * A run in flight. `user` is null when it continues the last reply rather than answering a new
 * message. `stored` turns true once a model has taken the request, which is when the server stores
 * the message: from then on the transcript has it.
 */
export type Live = { user: string | null; parts: Part[]; error: string | null; stored: boolean };

type RunsValue = {
  /** In-flight runs by session id; a finished run is dropped once the stored log has reloaded. */
  live: Record<number, Live>;
  stats: Record<number, ReplyStats>;
  /** `choice`, when given, is saved on the session with the message. */
  ask: (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">) => Promise<void>;
  /** Carries on the last reply where the output limit cut it off. */
  resume: (session: number) => Promise<void>;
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

  const run = useCallback(
    async (session: number, user: string | null, events: (signal: AbortSignal) => AsyncGenerator<AgentEvent>) => {
      const controller = new AbortController();
      aborts.current.set(session, controller);
      const started = Date.now();
      setLive((runs) => ({ ...runs, [session]: { user, parts: [], error: null, stored: false } }));
      setStats(({ [session]: _previous, ...rest }) => rest);
      let served: Served | null = null;
      try {
        for await (const event of events(controller.signal)) {
          if (event.type === "served") served = { model: event.model, tools: event.tools };
          // Any event but an error means a model took the request, so the server has stored it.
          if (event.type !== "error") update(session, (run) => (run.stored ? run : { ...run, stored: true }));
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

  const ask = useCallback(
    (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">) =>
      run(session, text, (signal) => sendMessage(session, text, signal, choice)),
    [run],
  );
  const resume = useCallback((session: number) => run(session, null, (signal) => continueReply(session, signal)), [run]);

  const stop = useCallback((session: number) => aborts.current.get(session)?.abort(), []);

  const value = useMemo(() => ({ live, stats, ask, resume, stop }), [live, stats, ask, resume, stop]);
  return <RunsContext.Provider value={value}>{children}</RunsContext.Provider>;
}
