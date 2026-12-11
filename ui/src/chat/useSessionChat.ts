import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { api } from "../api";
import { useRuns } from "./runs";
import { toTurns, type Turn } from "./turns";

/** Messages and the in-flight run for one session, plus a ref that keeps its scroller pinned to the newest text. */
export function useSessionChat(session: number | null, watch?: unknown) {
  const { live, stats, ask, stop } = useRuns();
  const messages = useQuery({
    queryKey: ["messages", session],
    queryFn: () => api.messages(session as number),
    enabled: session !== null,
  });
  const turns: Turn[] = toTurns(messages.data ?? []);
  const run = session === null ? undefined : live[session];

  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  useEffect(() => {
    const element = scroller.current;
    if (element && stuck.current) element.scrollTo({ top: element.scrollHeight });
  }, [messages.data, run, watch]);

  const onScroll = () => {
    const element = scroller.current;
    if (element) stuck.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };

  return {
    turns,
    run,
    stats: session === null ? undefined : stats[session],
    loading: messages.isLoading,
    scroller,
    onScroll,
    send: (text: string) => session !== null && void ask(session, text),
    stop: () => session !== null && stop(session),
  };
}
