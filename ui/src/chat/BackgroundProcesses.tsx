import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Square } from "lucide-react";

import { request } from "../api";

/** A process a chat started with start_process: it keeps running after the call, and after Asterick restarts. */
export type BackgroundProcess = { id: string; name: string; command: string; url: string | null; ended: boolean; started_at: number; tail: string };

export const processesKey = (session: number | null) => ["chat-processes", session] as const;

/** This chat's background processes, read again every 5 s while one runs. */
export function useBackgroundProcesses(session: number | null) {
  return useQuery({
    queryKey: processesKey(session),
    queryFn: () => request<BackgroundProcess[]>(`/api/sessions/${session}/processes`),
    enabled: session !== null,
    refetchInterval: (query) => ((query.state.data ?? []).some((process) => !process.ended) ? 5_000 : false),
  });
}

/** "Running in the background": each process with its address, Stop, and the last lines of its log. */
export function BackgroundProcesses({ session }: { session: number | null }) {
  const queryClient = useQueryClient();
  const processes = useBackgroundProcesses(session);
  const stop = useMutation({
    mutationFn: (id: string) => request<unknown>(`/api/sessions/${session}/processes/${encodeURIComponent(id)}/stop`, { method: "POST" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: processesKey(session) }),
  });
  const running = (processes.data ?? []).filter((process) => !process.ended);
  if (!running.length) return null;
  return (
    <section className="bg-processes" aria-label="Running in the background">
      <h3 className="bg-processes-head">Running in the background</h3>
      {running.map((process) => (
        <details key={process.id} className="bg-process">
          <summary>
            <span className="bg-process-dot" aria-hidden="true" />
            <span className="bg-process-name">{process.name}</span>
            {process.url && (
              <a className="bg-process-url" href={process.url} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>
                {process.url.replace(/^https?:\/\//, "")}
                <ExternalLink aria-hidden size={12} />
              </a>
            )}
            <button type="button" className="bg-process-stop" disabled={stop.isPending} onClick={(event) => { event.preventDefault(); stop.mutate(process.id); }} title="Stop it and everything it started">
              <Square size={11} aria-hidden="true" /> Stop
            </button>
          </summary>
          <p className="mono bg-process-command">$ {process.command}</p>
          <pre className="bg-process-tail">{process.tail || "No output yet."}</pre>
        </details>
      ))}
    </section>
  );
}
