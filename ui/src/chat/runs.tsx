import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { ApiError, api, askAgain, continueReply, generateImage, retryReply, saveArtifact, saveImage, sendMessage, watchRun, type AgentEvent, type ChatChoice, type ImageAsk, type Message, type SessionSummary } from "../api";
import { busyText } from "./chatGone";
import { cardsNotInTranscript, requestId, type QueuedDraw } from "./drawQueue";
import { endRunning } from "./parts/imageReducer";
import type { TypedFailure } from "./parts/notes";
import { LiveStore } from "./liveStore";
import { processesKey, touchesProcesses } from "./processes";
import { foldRun, type Live } from "./runFold";
import type { ReplyStats, Served } from "./turns";

export type { ReplyStats, Served } from "./turns";
export type { Live } from "./runFold";

type RunsValue = {
  /** In-flight runs by session id, read through `useLiveRun` and `useIsRunning`; a finished run is dropped once the stored log has reloaded. */
  store: LiveStore;
  stats: Record<number, ReplyStats>;
  /** Picture requests waiting for the chat's run to end, in the order asked. */
  queued: Record<number, QueuedDraw[]>;
  /**
   * `choice`, when given, is saved on the session with the message. `before` is how many stored messages come
   * before the run, as far as the page knows at send, so the log is cut there from the first frame.
   */
  ask: (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[], before?: number | null) => Promise<void>;
  /** Try again on a failed reply: the server goes on from its log and stores no new message. `before` as for `ask`. */
  retry: (session: number, before?: number | null) => Promise<void>;
  /** Draws a picture with no chat-model step: the Image chip, and the picture card's Regenerate, Variations and Edit. While the chat is busy it waits its turn, shown at once. */
  draw: (session: number, ask: ImageAsk) => Promise<void>;
  /** Takes a waiting picture request out of the line. */
  unqueue: (session: number, id: string) => void;
  /** Saves a picture into the chat's working folder, after his approval. */
  saveImage: (session: number, image: string, name?: string) => Promise<void>;
  /** Carries on the last reply where the output limit cut it off. */
  resume: (session: number) => Promise<void>;
  /** Asks the newest question again; the answer it had stays as an earlier version. `before` as for `ask`. */
  again: (session: number, choice?: Pick<ChatChoice, "model" | "thinking">, before?: number | null) => Promise<void>;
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

/** The run in flight on one chat; re-renders only when that run changes. */
export function useLiveRun(session: number | null): Live | undefined {
  const { store } = useRuns();
  return useSyncExternalStore(store.subscribe, () => (session === null ? undefined : store.get()[session]));
}

/** Whether a chat has a run going (not failed, not a finished one kept for its picture), and whether it is drawing. */
export function useRunState(session: number): { running: boolean; drawing: boolean } {
  const { store } = useRuns();
  const running = useSyncExternalStore(store.subscribe, () => {
    const run = store.get()[session];
    return Boolean(run && !run.error && !run.ended);
  });
  const drawing = useSyncExternalStore(store.subscribe, () => store.get()[session]?.parts.some((part) => part.kind === "image" && part.status === "running") ?? false);
  return { running, drawing };
}

type Events = (signal: AbortSignal) => AsyncGenerator<AgentEvent>;

/** Events folded at once rather than at the next frame. */
const URGENT = new Set<AgentEvent["type"]>(["error", "finished", "permission_asked", "permission_settled", "no_folder", "image_done", "image_failed"]);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A refusal before the stream began, as a sentence with its way out: never a raw string. */
function refusalOf(error: unknown): { message: string; failure: TypedFailure | null } {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof ApiError) || !error.code) return { message, failure: null };
  const words = error.code === "busy" ? busyText(error.body?.what as string | undefined) : message.replace(/^[a-z_]+:\s*/, "");
  return { message: words, failure: { message: words, code: error.code, action: null, retryAt: null, choices: [] } };
}

/** Names a chat that has no title yet after his first line, at send, so the sidebar does not say "Chat 101" for the whole run. */
export function nameSession(queryClient: ReturnType<typeof useQueryClient>, session: number, text: string) {
  const title = text.split("\n")[0]?.trim();
  if (!title) return;
  queryClient.setQueryData<SessionSummary[]>(["sessions"], (list) => list?.map((row) => (row.id === session && !row.title?.trim() ? { ...row, title } : row)));
}

/** Owns streaming runs above the router, so a run keeps going while the user changes screens. */
export function RunsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [store] = useState(() => new LiveStore());
  const [stats, setStats] = useState<Record<number, ReplyStats>>({});
  const [queued, setQueued] = useState<Record<number, QueuedDraw[]>>({});
  const aborts = useRef(new Map<number, AbortController>());
  /** Sessions he pressed Stop on: a picture still developing when the stream ends was cancelled, not lost. */
  const stopped = useRef(new Set<number>());
  const tokens = useRef(0);
  /** The latest live runs and queue, read where a state updater cannot be. */
  const liveNow = { get current() { return store.get(); } };
  const queueNow = useRef(new Map<number, QueuedDraw[]>());

  /** Changes the run only while it is still the run `token` names. */
  const update = useCallback((session: number, token: number, change: (run: Live) => Live) => store.update(session, token, change), [store]);

  const setQueue = useCallback((session: number, queue: QueuedDraw[]) => {
    queueNow.current.set(session, queue);
    setQueued((all) => ({ ...all, [session]: queue }));
  }, []);

  // Set below, once `run` exists: what happens when a run ends (the next waiting picture) and a re-attach.
  const after = useRef<{ next: (session: number) => void; reattach: (session: number) => Promise<boolean> }>({ next: () => undefined, reattach: async () => false });

  /**
   * Streams one run. Returns whether it showed anything (an attach to nothing does not). A second run on a chat
   * whose stream this page already holds is refused here, so it can never overwrite the first one's card.
   */
  const run = useCallback(
    async (session: number, user: string | null, events: Events, attaching = false, drawing: ImageAsk | null = null, before: number | null = null, retry = false): Promise<boolean> => {
      if (aborts.current.has(session)) return false;
      const controller = new AbortController();
      aborts.current.set(session, controller);
      tokens.current += 1;
      const token = tokens.current;
      let started = Date.now();
      // A run being attached to shows only once the server says there is one.
      let shown = !attaching;
      // Events replayed on attaching happened earlier, so they do not reset the quiet.
      let replaying = false;
      let finished = false;
      let dropped: string | null = null;
      const fresh = (): Live => ({ user, parts: [], error: null, failure: null, drawing, ...(retry ? { retry } : {}), stored: false, before, quietSince: new Date().toISOString(), token });
      if (shown) {
        store.set((runs) => ({ ...runs, [session]: fresh() }));
        setStats(({ [session]: _previous, ...rest }) => rest);
      }
      let served: Served | null = null;
      // Call names by id: a finished call names no tool.
      const names = new Map<string, string>();
      try {
        for await (const event of events(controller.signal)) {
          if (event.type === "tool_started" && event.id) names.set(event.id, event.name);
          // A process started or stopped shows in the list at once, not at the next reload.
          if (touchesProcesses(event, names)) void queryClient.invalidateQueries({ queryKey: processesKey(session) });
          const at = { now: new Date().toISOString(), replaying };
          if (event.type === "attached") {
            shown = true;
            replaying = true;
            started = new Date(event.started_at).getTime();
            // Re-attaching after a dropped stream keeps what the page asked, so Try again still knows it was a drawing.
            store.set((runs) => ({ ...runs, [session]: foldRun({ ...fresh(), drawing: runs[session]?.drawing ?? drawing, retry: runs[session]?.retry ?? retry }, event, at) }));
            setStats(({ [session]: _previous, ...rest }) => rest);
            continue;
          }
          if (event.type === "caught_up") {
            replaying = false;
            continue;
          }
          if (event.type === "served") served = { model: event.model, tools: event.tools, ...(event.build ? { build: event.build } : {}) };
          if (event.type === "finished") {
            finished = true;
            const seconds = Math.round((Date.now() - started) / 1000);
            setStats((all) => ({ ...all, [session]: { tokensPerSecond: event.tokens_per_second ?? null, seconds, served } }));
          }
          if (event.type === "error") finished = true;
          // Words are folded once a frame; an end, a failure or a question to him at once.
          store.push(session, token, event, at, URGENT.has(event.type));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          // Refused before it began (409, 410): a sentence, not a raw string. A stream that broke mid-run is not
          // an error yet: the run is the server's, so the page watches it again first.
          if (error instanceof ApiError && error.status !== undefined) {
            const refusal = refusalOf(error);
            update(session, token, (run) => ({ ...run, error: refusal.message, failure: refusal.failure }));
          } else dropped = error instanceof Error ? error.message : String(error);
        }
      } finally {
        // Only this run's own handle: a later run's is not touched.
        if (aborts.current.get(session) === controller) aborts.current.delete(session);
        const wasStopped = stopped.current.delete(session);
        if (dropped !== null && shown && !finished && (await after.current.reattach(session))) {
          // Watching the rest of the same run; its own end does the rest.
        } else {
          // The stream closes on Stop with no image_failed: a picture left developing says what happened.
          update(session, token, (run) => ({ ...run, parts: endRunning(run.parts, wasStopped, Date.now()) }));
          if (shown) await settle(session, token, dropped);
          after.current.next(session);
        }
      }
      return shown;
    },
    // `settle` is stable: it reads only refs and the query client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, update],
  );

  /**
   * After a run ends: reload the transcript, and drop the live card once the transcript holds what it showed.
   * Only the log is waited for; the rest reloads behind it, so a finished run never lingers as "live".
   */
  async function settle(session: number, token: number, dropped: string | null) {
    // Tools may also have changed drafts and the feed. The model list has its own event.
    for (const queryKey of [["sessions"], ["drafts"], ["x-feed"], ["chat-choice", session], ["chat-images", session], processesKey(session)]) void queryClient.invalidateQueries({ queryKey });
    // The server log is the source of truth.
    await queryClient.invalidateQueries({ queryKey: ["messages", session] });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = liveNow.current[session];
      if (!current || current.token !== token) return;
      // Keep a failed run visible; a finished one is in the reloaded transcript.
      if (current.error) return;
      const messages = queryClient.getQueryData<Message[]>(["messages", session]) ?? [];
      const left = cardsNotInTranscript(current.parts, messages);
      if (!left.length) {
        // A dropped stream whose run had ended: nothing is lost if the transcript holds it.
        if (dropped !== null && !current.stored) update(session, token, (run) => ({ ...run, error: `The connection closed: ${dropped}` }));
        else
          store.set((runs) => {
            if (runs[session]?.token !== token) return runs;
            const { [session]: _finished, ...rest } = runs;
            return rest;
          });
        return;
      }
      // Its picture is saved but the transcript is not there yet: the card stays, and the log is read again.
      // The stored turn is drawn whole from here, so the cut is dropped.
      update(session, token, (run) => ({ ...run, user: null, parts: left, ended: true, before: null }));
      await pause(1500);
      await queryClient.invalidateQueries({ queryKey: ["messages", session] });
    }
  }

  const ask = useCallback(
    async (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[], before: number | null = null) => {
      nameSession(queryClient, session, text);
      await run(session, text, (signal) => sendMessage(session, text, signal, choice, attachments), false, null, before);
    },
    [run, queryClient],
  );
  const retry = useCallback(async (session: number, before: number | null = null) => void (await run(session, null, (signal) => retryReply(session, signal), false, null, before, true)), [run]);
  const startDraw = useCallback(
    async (session: number, ask: ImageAsk) => {
      // One id per request: Try again after a dropped stream watches the same draw instead of making a second picture.
      const request = { ...ask, request_id: ask.request_id ?? requestId() };
      await run(session, request.prompt, (signal) => generateImage(session, request, signal), false, request);
    },
    [run],
  );
  const draw = useCallback(
    async (session: number, ask: ImageAsk) => {
      const current = liveNow.current[session];
      const busy = aborts.current.has(session) || (current !== undefined && !current.error && !current.ended);
      if (!busy) return startDraw(session, ask);
      const queue = queueNow.current.get(session) ?? [];
      setQueue(session, [...queue, { id: `queued-${requestId()}`, ask, at: new Date().toISOString() }]);
    },
    [startDraw, setQueue],
  );
  const unqueue = useCallback(
    (session: number, id: string) => setQueue(session, (queueNow.current.get(session) ?? []).filter((queued) => queued.id !== id)),
    [setQueue],
  );
  const savePicture = useCallback(async (session: number, image: string, name?: string) => void (await run(session, null, (signal) => saveImage(session, image, name, signal))), [run]);
  const resume = useCallback(async (session: number) => void (await run(session, null, (signal) => continueReply(session, signal))), [run]);
  const again = useCallback(
    async (session: number, choice?: Pick<ChatChoice, "model" | "thinking">, before: number | null = null) => void (await run(session, null, (signal) => askAgain(session, signal, choice), false, null, before)),
    [run],
  );
  const save = useCallback(
    async (session: number, files: { path: string; content: string }[], incomplete = false) => void (await run(session, null, (signal) => saveArtifact(session, files, signal, incomplete))),
    [run],
  );
  const attach = useCallback(
    async (session: number) => {
      if (aborts.current.has(session)) return;
      await run(session, null, (signal) => watchRun(session, signal), true);
    },
    [run],
  );
  after.current = {
    // The next picture waiting on this chat, in the order asked.
    next: (session) => {
      const [first, ...rest] = queueNow.current.get(session) ?? [];
      if (!first) return;
      setQueue(session, rest);
      void startDraw(session, first.ask);
    },
    reattach: (session) => run(session, null, (signal) => watchRun(session, signal), true),
  };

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
    () => ({ store, stats, queued, ask, retry, draw, unqueue, saveImage: savePicture, resume, again, save, stop, attach }),
    [store, stats, queued, ask, retry, draw, unqueue, savePicture, resume, again, save, stop, attach],
  );
  return <RunsContext.Provider value={value}>{children}</RunsContext.Provider>;
}
