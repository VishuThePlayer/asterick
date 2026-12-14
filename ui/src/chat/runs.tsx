import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { ApiError, api, continueReply, generateImage, saveArtifact, saveImage, sendMessage, watchRun, type AgentEvent, type ChatChoice, type ImageAsk, type Message } from "../api";
import { busyText } from "./chatGone";
import { cardsNotInTranscript, requestId, type QueuedDraw } from "./drawQueue";
import { endRunning } from "./parts/imageReducer";
import { failureOfEvent, type TypedFailure } from "./parts/notes";
import { applyEvent, type Part, type ReplyStats, type Served } from "./turns";

export type { ReplyStats, Served } from "./turns";

/**
 * A run in flight. `user` is null when it continues the last reply rather than answering a new
 * message. `stored` turns true once a model has taken the request, which is when the server stores
 * the message: from then on the transcript has it. `before` is set on a run this page attached to
 * mid-turn: how many stored messages came before it. `quietSince` is when it last said anything.
 * `token` tells this run from a later one on the same chat, so a stale stream never writes into a
 * newer card. `ended` is a finished run kept only for picture cards the transcript does not hold yet.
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
  token: number;
  ended?: boolean;
};

type RunsValue = {
  /** In-flight runs by session id; a finished run is dropped once the stored log has reloaded. */
  live: Record<number, Live>;
  stats: Record<number, ReplyStats>;
  /** Picture requests waiting for the chat's run to end, in the order asked. */
  queued: Record<number, QueuedDraw[]>;
  /** `choice`, when given, is saved on the session with the message. */
  ask: (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[]) => Promise<void>;
  /** Draws a picture with no chat-model step: the Image chip, and the picture card's Regenerate, Variations and Edit. While the chat is busy it waits its turn, shown at once. */
  draw: (session: number, ask: ImageAsk) => Promise<void>;
  /** Takes a waiting picture request out of the line. */
  unqueue: (session: number, id: string) => void;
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

type Events = (signal: AbortSignal) => AsyncGenerator<AgentEvent>;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A refusal before the stream began, as a sentence with its way out: never a raw string. */
function refusalOf(error: unknown): { message: string; failure: TypedFailure | null } {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof ApiError) || !error.code) return { message, failure: null };
  const words = error.code === "busy" ? busyText(error.body?.what as string | undefined) : message.replace(/^[a-z_]+:\s*/, "");
  return { message: words, failure: { message: words, code: error.code, action: null, retryAt: null, choices: [] } };
}

/** Owns streaming runs above the router, so a run keeps going while the user changes screens. */
export function RunsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [live, setLive] = useState<Record<number, Live>>({});
  const [stats, setStats] = useState<Record<number, ReplyStats>>({});
  const [queued, setQueued] = useState<Record<number, QueuedDraw[]>>({});
  const aborts = useRef(new Map<number, AbortController>());
  /** Sessions he pressed Stop on: a picture still developing when the stream ends was cancelled, not lost. */
  const stopped = useRef(new Set<number>());
  const tokens = useRef(0);
  /** The latest live runs and queue, read where a state updater cannot be. */
  const liveNow = useRef(live);
  liveNow.current = live;
  const queueNow = useRef(new Map<number, QueuedDraw[]>());

  /** Changes the run only while it is still the run `token` names. */
  const update = useCallback((session: number, token: number, change: (run: Live) => Live) => {
    setLive((runs) => (runs[session]?.token === token ? { ...runs, [session]: change(runs[session]) } : runs));
  }, []);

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
    async (session: number, user: string | null, events: Events, attaching = false, drawing: ImageAsk | null = null): Promise<boolean> => {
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
      const fresh = (): Live => ({ user, parts: [], error: null, failure: null, drawing, stored: false, before: null, quietSince: new Date().toISOString(), token });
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
            // Re-attaching after a dropped stream keeps what the page asked, so Try again still knows it was a drawing.
            setLive((runs) => {
              const was = runs[session];
              const head: Live = { ...fresh(), user: event.user, drawing: was?.drawing ?? drawing, stored: true, before: event.before, quietSince: event.quiet_since };
              return { ...runs, [session]: head };
            });
            setStats(({ [session]: _previous, ...rest }) => rest);
            continue;
          }
          if (event.type === "caught_up") {
            replaying = false;
            continue;
          }
          if (!replaying) update(session, token, (run) => ({ ...run, quietSince: new Date().toISOString() }));
          if (event.type === "served") served = { model: event.model, tools: event.tools, ...(event.build ? { build: event.build } : {}) };
          // Any event but an error means a model took the request, so the server has stored it.
          if (event.type !== "error") update(session, token, (run) => (run.stored ? run : { ...run, stored: true }));
          if (event.type === "finished") {
            finished = true;
            const seconds = Math.round((Date.now() - started) / 1000);
            setStats((all) => ({ ...all, [session]: { tokensPerSecond: event.tokens_per_second ?? null, seconds, served } }));
          }
          if (event.type === "error") finished = true;
          update(session, token, (run) =>
            event.type === "error" ? { ...run, error: event.message, failure: failureOfEvent(event) } : { ...run, parts: applyEvent(run.parts, event) },
          );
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

  /** After a run ends: reload the transcript, and drop the live card once the transcript holds what it showed. */
  async function settle(session: number, token: number, dropped: string | null) {
    const reload = () =>
      Promise.all(
        [["messages", session], ["sessions"], ["drafts"], ["x-feed"], ["chat-choice", session], ["chat-models"], ["chat-images", session]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    // The server log is the source of truth; tools may also have changed drafts and the feed.
    await reload();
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
          setLive((runs) => {
            if (runs[session]?.token !== token) return runs;
            const { [session]: _finished, ...rest } = runs;
            return rest;
          });
        return;
      }
      // Its picture is saved but the transcript is not there yet: the card stays, and the log is read again.
      update(session, token, (run) => ({ ...run, user: null, parts: left, ended: true }));
      await pause(1500);
      await queryClient.invalidateQueries({ queryKey: ["messages", session] });
    }
  }

  const ask = useCallback(
    async (session: number, text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[]) => {
      await run(session, text, (signal) => sendMessage(session, text, signal, choice, attachments));
    },
    [run],
  );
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
    () => ({ live, stats, queued, ask, draw, unqueue, saveImage: savePicture, resume, save, stop, attach }),
    [live, stats, queued, ask, draw, unqueue, savePicture, resume, save, stop, attach],
  );
  return <RunsContext.Provider value={value}>{children}</RunsContext.Provider>;
}
