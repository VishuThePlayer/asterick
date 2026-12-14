import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { api, continueReply, generateImage, saveArtifact, saveImage, sendMessage, watchRun, type AgentEvent, type ChatChoice, type ImageAsk } from "../api";
import { endRunning } from "./parts/imageReducer";
import { failureOfEvent, type TypedFailure } from "./parts/notes";
import { applyEvent, type Part, type ReplyStats, type Served } from "./turns";

export type { ReplyStats, Served } from "./turns";

/**
 * A run in flight. `user` is null when it continues the last reply rather than answering a new
 * message. `stored` turns true once a model has taken the request, which is when the server stores
 * the message: from then on the transcript has it. `before` is set on a run this page attached to
 * mid-turn: how many stored messages came before it. `quietSince` is when it last said anything.
 */
export type Live = {
  user: string | null;
  parts: Part[];
  error: string | null;
  /** The error's code and what it asks him to do, when the server typed it (sign in, start Comma, pick a model). */
  failure: TypedFailure | null;
  /** A drawing request: Try again draws it again rather than sending its prompt as a message. */
  drawing: ImageAsk | null;
  stored: boolean;
  before: number | null;
  quietSince: string;
};

type RunsValue = {
  /** In-flight runs by session id; a finished run is dropped once the stored log has reloaded. */
  live: Record<number, Live>;
  stats: Record<number, ReplyStats>;
  /** `choice`, when given, is saved on the session with the message. */
  ask: (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[]) => Promise<void>;
  /** Draws a picture with no chat-model step: the Image chip, and the picture card's Regenerate, Variations and Edit. */
  draw: (session: number, ask: ImageAsk) => Promise<void>;
  /** Saves a picture into the chat's working folder, after his approval. */
  saveImage: (session: number, image: string, name?: string) => Promise<void>;
  /** Carries on the last reply where the output limit cut it off. */
  resume: (session: number) => Promise<void>;
  /** Writes an artifact's files into the chat's working folder, through write_file and its permissions. */
  save: (session: number, files: { path: string; content: string }[], incomplete?: boolean) => Promise<void>;
  stop: (session: number) => void;
  /** Watches the run in flight on a session this page did not start, if there is one. */
  attach: (session: number) => Promise<void>;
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
  /** Sessions he pressed Stop on: a picture still developing when the stream ends was cancelled, not lost. */
  const stopped = useRef(new Set<number>());

  const update = useCallback((session: number, change: (run: Live) => Live) => {
    setLive((runs) => (runs[session] ? { ...runs, [session]: change(runs[session]) } : runs));
  }, []);

  const run = useCallback(
    async (session: number, user: string | null, events: (signal: AbortSignal) => AsyncGenerator<AgentEvent>, attaching = false, drawing: ImageAsk | null = null) => {
      const controller = new AbortController();
      aborts.current.set(session, controller);
      let started = Date.now();
      // A run being attached to shows only once the server says there is one.
      let shown = !attaching;
      // Events replayed on attaching happened earlier, so they do not reset the quiet.
      let replaying = false;
      const fresh = (): Live => ({ user, parts: [], error: null, failure: null, drawing, stored: false, before: null, quietSince: new Date().toISOString() });
      if (shown) {
        setLive((runs) => ({ ...runs, [session]: fresh() }));
        setStats(({ [session]: _previous, ...rest }) => rest);
      }
      let served: Served | null = null;
      try {
        for await (const event of events(controller.signal)) {
          if (event.type === "attached") {
            shown = true;
            replaying = true;
            started = new Date(event.started_at).getTime();
            const head: Live = { ...fresh(), user: event.user, stored: true, before: event.before, quietSince: event.quiet_since };
            setLive((runs) => ({ ...runs, [session]: head }));
            setStats(({ [session]: _previous, ...rest }) => rest);
            continue;
          }
          if (event.type === "caught_up") {
            replaying = false;
            continue;
          }
          if (!replaying) update(session, (run) => ({ ...run, quietSince: new Date().toISOString() }));
          if (event.type === "served") served = { model: event.model, tools: event.tools, ...(event.build ? { build: event.build } : {}) };
          // Any event but an error means a model took the request, so the server has stored it.
          if (event.type !== "error") update(session, (run) => (run.stored ? run : { ...run, stored: true }));
          if (event.type === "finished") {
            const seconds = Math.round((Date.now() - started) / 1000);
            setStats((all) => ({ ...all, [session]: { tokensPerSecond: event.tokens_per_second ?? null, seconds, served } }));
          }
          update(session, (run) =>
            event.type === "error" ? { ...run, error: event.message, failure: failureOfEvent(event) } : { ...run, parts: applyEvent(run.parts, event) },
          );
        }
      } catch (error) {
        if (!controller.signal.aborted) update(session, (run) => ({ ...run, error: error instanceof Error ? error.message : String(error) }));
      } finally {
        aborts.current.delete(session);
        // The stream closes on Stop with no image_failed: a picture left developing says what happened.
        const wasStopped = stopped.current.delete(session);
        update(session, (run) => ({ ...run, parts: endRunning(run.parts, wasStopped, Date.now()) }));
        // Nothing was running where this page looked, so nothing changed.
        if (shown) {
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
      }
    },
    [queryClient, update],
  );

  const ask = useCallback(
    (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[]) =>
      run(session, text, (signal) => sendMessage(session, text, signal, choice, attachments)),
    [run],
  );
  const draw = useCallback((session: number, ask: ImageAsk) => run(session, ask.prompt, (signal) => generateImage(session, ask, signal), false, ask), [run]);
  const savePicture = useCallback((session: number, image: string, name?: string) => run(session, null, (signal) => saveImage(session, image, name, signal)), [run]);
  const resume = useCallback((session: number) => run(session, null, (signal) => continueReply(session, signal)), [run]);
  const save = useCallback((session: number, files: { path: string; content: string }[], incomplete = false) => run(session, null, (signal) => saveArtifact(session, files, signal, incomplete)), [run]);
  const attach = useCallback(
    async (session: number) => {
      if (aborts.current.has(session)) return;
      await run(session, null, (signal) => watchRun(session, signal), true);
    },
    [run],
  );

  // The run is the server's, so leaving its stream does not stop it: Stop asks, and the stream ends.
  // An older server stopped a run only when its stream was dropped.
  const stop = useCallback((session: number) => {
    const controller = aborts.current.get(session);
    if (controller) stopped.current.add(session);
    api.stopRun(session).then(
      ({ stopped }) => stopped || controller?.abort(),
      () => controller?.abort(),
    );
  }, []);

  const value = useMemo(
    () => ({ live, stats, ask, draw, saveImage: savePicture, resume, save, stop, attach }),
    [live, stats, ask, draw, savePicture, resume, save, stop, attach],
  );
  return <RunsContext.Provider value={value}>{children}</RunsContext.Provider>;
}
