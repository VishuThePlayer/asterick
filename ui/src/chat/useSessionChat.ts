import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { api, ApiError, type ChatChoice, type ImageAsk } from "../api";
import { onRunStarted } from "../shell/serverEvents";
import { useLiveRun, useRuns } from "./runs";
import { expectedBefore, settledMessages, toTurns, type Turn } from "./turns";

/** The stored messages and the in-flight run for one session. */
export function useSessionChat(session: number | null) {
  const { stats, queued, ask, retry, draw, resume, again, stop, attach } = useRuns();
  const messages = useQuery({
    queryKey: ["messages", session],
    queryFn: () => api.messages(session as number),
    enabled: session !== null,
    // A chat in the trash (410) or never there (404) says so at once; only real failures are tried again.
    retry: (count, error) => !(error instanceof ApiError && (error.status === 410 || error.status === 404)) && count < 3,
  });
  const run = useLiveRun(session);
  // A chat opened mid-turn, or one a run starts on from elsewhere, is watched like one sent from here.
  useEffect(() => {
    if (session === null) return;
    void attach(session);
    return onRunStarted((started) => started === session && void attach(session));
  }, [session, attach]);
  // Read again only when the log or the cut changes, not on every streamed word.
  const error = run?.error ?? null;
  const before = run?.before ?? null;
  const turns: Turn[] = useMemo(() => toTurns(settledMessages(messages.data ?? [], { user: null, parts: [], error, stored: true, before })), [messages.data, error, before]);

  return {
    turns,
    run,
    queued: session === null ? [] : (queued[session] ?? []),
    stats: session === null ? undefined : stats[session],
    loading: messages.isLoading,
    error: messages.error,
    reload: () => void messages.refetch(),
    // The cut is known at send, so the stored log never shows the run's own question while it streams.
    send: (text: string, choice?: Pick<ChatChoice, "model" | "thinking">, attachments?: string[]) =>
      session !== null && void ask(session, text, choice, attachments, messages.data ? expectedBefore(messages.data, text, Boolean(attachments?.length)) : null),
    // Try again on a failed reply: no new message, so the cut is after the whole log.
    retry: () => session !== null && void retry(session, messages.data ? expectedBefore(messages.data, null) : null),
    draw: (request: ImageAsk) => session !== null && void draw(session, request),
    resume: () => session !== null && void resume(session),
    // The new answer comes after every stored message, the earlier versions included.
    again: (choice?: Pick<ChatChoice, "model" | "thinking">) => session !== null && void again(session, choice, messages.data?.length ?? null),
    stop: () => session !== null && stop(session),
  };
}
