import { LoaderCircle, Sparkles } from "lucide-react";

import { api } from "../api";
import { useEngineRun, useEngineRunning } from "./hooks";

/** Three grey rows in the shape of the content that is on its way. */
export function SkeletonRows() {
  return (
    <div className="skeleton-rows" aria-busy="true" aria-label="Loading">
      {[0, 1, 2].map((row) => (
        <div key={row} className="skeleton-row" />
      ))}
    </div>
  );
}

/** One sentence and the one thing to do about it. */
export function EmptyState({ children }: { children: string }) {
  const next = useEngineRun(api.draftNext);
  const running = useEngineRunning();
  return (
    <div className="empty-state">
      <p>{children}</p>
      <button type="button" className="chip-btn" disabled={running} onClick={() => next.mutate()}>
        {running ? <LoaderCircle className="spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
        Draft next story
      </button>
      {next.error && <p className="error">{next.error.message}</p>}
    </div>
  );
}
