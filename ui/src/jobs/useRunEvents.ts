import { useEffect, useState } from "react";

import { jobsApi, type RunEvent } from "./api";

const RETRY_MS = 2000;
const KEEP = 400;
const FINISHED = ["done", "failed", "stopped"];

/**
 * A run's events: the history first, then, while it is live, the stream. Anything already seen is skipped,
 * and a dropped stream asks the engine where the run stands before reconnecting.
 */
export function useRunEvents(runId: string | null, live: boolean): RunEvent[] {
  const [events, setEvents] = useState<RunEvent[]>([]);

  useEffect(() => {
    setEvents([]);
    if (!runId) return;
    let cancelled = false;
    let next = 0;
    let source: EventSource | null = null;
    let timer: number | undefined;

    const add = (incoming: RunEvent[]) => {
      const fresh = incoming.filter((event) => event.seq >= next);
      const last = fresh.at(-1);
      if (!last) return;
      next = last.seq + 1;
      setEvents((list) => [...list, ...fresh].slice(-KEEP));
    };

    const open = () => {
      source = new EventSource(jobsApi.eventsUrl(runId, next));
      source.onmessage = (message: MessageEvent<string>) => {
        try {
          add([JSON.parse(message.data) as RunEvent]);
        } catch {
          // A malformed line is skipped.
        }
      };
      source.onerror = () => {
        source?.close();
        timer = window.setTimeout(() => void sync(), RETRY_MS);
      };
    };

    const sync = async () => {
      try {
        const body = await jobsApi.run(runId, next);
        if (cancelled) return;
        add(body.events);
        if (live && !FINISHED.includes(body.run.status)) open();
      } catch {
        if (!cancelled && live) timer = window.setTimeout(() => void sync(), RETRY_MS);
      }
    };

    void sync();
    return () => {
      cancelled = true;
      source?.close();
      window.clearTimeout(timer);
    };
  }, [runId, live]);

  return events;
}
