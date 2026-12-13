import { useEffect, useState } from "react";

import type { SystemSnapshot } from "../api";
import { liveEventSource } from "../shell/eventSource";

type Stream = { snapshot: SystemSnapshot | null; receivedAt: number | null; connected: boolean };

/** The live system snapshots. Opening the stream is what makes the server sample; closing it stops that. */
export function useSystemStream(): Stream {
  const [stream, setStream] = useState<Stream>({ snapshot: null, receivedAt: null, connected: false });

  useEffect(() => {
    return liveEventSource("/api/system/stream", (source) => {
      source.onopen = () => setStream((now) => ({ ...now, connected: true }));
      source.onerror = () => setStream((now) => ({ ...now, connected: false }));
      source.onmessage = (message: MessageEvent<string>) => {
        try {
          setStream({ snapshot: JSON.parse(message.data) as SystemSnapshot, receivedAt: Date.now(), connected: true });
        } catch {
          // A malformed snapshot is skipped; the next one replaces it.
        }
      };
    });
  }, []);

  return stream;
}
