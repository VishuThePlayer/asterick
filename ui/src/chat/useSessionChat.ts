import { useQuery } from "@tanstack/react-query";

import { api, type ChatChoice } from "../api";
import { useRuns } from "./runs";
import { toTurns, type Turn } from "./turns";

/** The stored messages and the in-flight run for one session. */
export function useSessionChat(session: number | null) {
  const { live, stats, ask, resume, stop } = useRuns();
  const messages = useQuery({
    queryKey: ["messages", session],
    queryFn: () => api.messages(session as number),
    enabled: session !== null,
  });
  const turns: Turn[] = toTurns(messages.data ?? []);
  const run = session === null ? undefined : live[session];

  return {
    turns,
    run,
    stats: session === null ? undefined : stats[session],
    loading: messages.isLoading,
    error: messages.error,
    reload: () => void messages.refetch(),
    send: (text: string, choice?: Pick<ChatChoice, "model" | "thinking">) => session !== null && void ask(session, text, choice),
    resume: () => session !== null && void resume(session),
    stop: () => session !== null && stop(session),
  };
}
