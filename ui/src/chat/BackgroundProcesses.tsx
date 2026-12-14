import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Square } from "lucide-react";
import { Fragment, useState } from "react";

import { request } from "../api";
import { processesKey, processPollMs, type BackgroundProcess } from "./processes";
import { useLiveRun } from "./runs";

export { processesKey, type BackgroundProcess } from "./processes";

/** This chat's background processes, read again every 5 s while one runs or while the chat's run is live. */
export function useBackgroundProcesses(session: number | null) {
  const run = useLiveRun(session);
  const running = Boolean(run && !run.error && !run.ended);
  return useQuery({
    queryKey: processesKey(session),
    queryFn: () => request<BackgroundProcess[]>(`/api/sessions/${session}/processes`),
    enabled: session !== null,
    refetchInterval: (query) => processPollMs(query.state.data, running),
  });
}

/** "Running in the background": each process with its address, Stop, and the last lines of its log. */
export function BackgroundProcesses({ session }: { session: number | null }) {
  const queryClient = useQueryClient();
  const processes = useBackgroundProcesses(session);
  // A Stop the server could not finish (409: part of it is still alive) keeps the row, saying so with its words.
  const [survived, setSurvived] = useState<Record<string, string>>({});
  const stop = useMutation({
    mutationFn: (id: string) => request<unknown>(`/api/sessions/${session}/processes/${encodeURIComponent(id)}/stop`, { method: "POST" }),
    onSuccess: (_done, id) => setSurvived(({ [id]: _was, ...rest }) => rest),
    onError: (error, id) => setSurvived((all) => ({ ...all, [id]: error instanceof Error ? error.message : String(error) })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: processesKey(session) }),
  });
  const running = (processes.data ?? []).filter((process) => !process.ended);
  if (!running.length) return null;
  return (
    <section className="bg-processes" aria-label="Running in the background">
      <h3 className="bg-processes-head">Running in the background</h3>
      {running.map((process) => (
        <Fragment key={process.id}>
          <details className="bg-process">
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
          {/* Outside the fold, so it is seen with the row closed. */}
          {survived[process.id] && (
            <p className="bg-process-survived" role="alert">
              <strong>Still running.</strong> {survived[process.id]}
            </p>
          )}
        </Fragment>
      ))}
    </section>
  );
}
