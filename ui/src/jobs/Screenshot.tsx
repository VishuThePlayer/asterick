import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Skeleton } from "../ui/Skeleton";
import { jobsApi } from "./api";
import { useNow } from "./hooks";

const LIVE_REFRESH_MS = 2000;

/** The run's browser tab at 16:10, with its age. It refreshes by itself while the run is live; click to zoom. */
export function Screenshot({ runId, live }: { runId: string; live: boolean }) {
  const view = useQuery({
    queryKey: ["job-engine", "view", runId],
    queryFn: () => jobsApi.agentView(runId),
    refetchInterval: live ? LIVE_REFRESH_MS : false,
    // The picture is of a page the user may be signed in to, so nothing keeps it once the view closes.
    gcTime: 0,
    retry: false,
  });
  const [zoomed, setZoomed] = useState(false);
  const now = useNow();

  if (view.data) {
    const age = Math.max(Math.round((now - view.data.at) / 1000), 0);
    return (
      <figure className="screenshot">
        <button type="button" className="screenshot-hit" aria-label="Zoom the browser tab" onClick={() => setZoomed(true)}>
          <img src={view.data.image} alt="The agent's browser tab" />
        </button>
        <figcaption className="screenshot-caption mono">
          {live && <span className="screenshot-live">Live</span>}
          <span>Captured {age}s ago</span>
          <IconButton icon={RefreshCw} label="Refresh the picture" size="sm" disabled={view.isFetching} onClick={() => void view.refetch()} />
        </figcaption>
        <Dialog open={zoomed} onClose={() => setZoomed(false)} title="Browser tab" size="wide">
          <img className="screenshot-zoom" src={view.data.image} alt="The agent's browser tab, enlarged" />
        </Dialog>
      </figure>
    );
  }
  if (view.isLoading) return <Skeleton className="screenshot-frame" height="auto" />;
  return (
    <div className="screenshot-frame screenshot-empty">
      <p className="quiet">{view.error?.message.startsWith("No browser") ? "No tab open" : "Could not capture"}</p>
      <Button size="sm" onClick={() => void view.refetch()}>Retry</Button>
    </div>
  );
}
