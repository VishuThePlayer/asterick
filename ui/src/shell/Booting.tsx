import { useEffect, useState } from "react";

import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";
import "./shell.css";

const SLOW_MS = 4000;

/**
 * Before the session is known: the shell's outline instead of a bare line, and never a state without a control.
 * After 4 s it says it is still connecting, and on an error it says the error; both offer Try again.
 */
export function Booting({ error, retrying, onRetry }: { error: Error | null; retrying: boolean; onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const message = error ? `Could not reach Asterick: ${error.message}` : slow ? "Still connecting to Asterick" : null;

  return (
    <div className="shell booting" aria-busy={message === null}>
      <div className="sidebar booting-sidebar" data-open="false" aria-hidden="true">
        <Skeleton width="55%" height={18} />
        <Skeleton width="80%" height={12} />
        <Skeleton width="70%" height={12} />
        <Skeleton width="75%" height={12} />
      </div>
      <main className="main">
        <div className="column booting-body">
          <Skeleton width="30%" height={24} />
          <Skeleton width="85%" height={14} />
          <Skeleton width="70%" height={14} />
          <Skeleton width="60%" height={14} />
          {message ? (
            <div className="booting-note" role={error ? "alert" : "status"}>
              <p className={error ? "error" : "quiet"}>{message}</p>
              <Button size="sm" loading={retrying} onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : (
            <p className="sr-only" role="status">
              Connecting…
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
