import { useCallback, useEffect, useRef, useState } from "react";

export const UNDO_WINDOW_MS = 5000;

/**
 * Holds discarded drafts or jobs for a few seconds so they can be brought back.
 * Discarding again, choosing a reason, the timer or leaving the screen commits the held ones.
 */
export function useDeferredDiscard<Id extends string | number>(commit: (id: Id, reason?: string) => void) {
  const [heldIds, setHeldIds] = useState<Id[]>([]);
  const held = useRef<Id[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const release = useCallback(() => {
    window.clearTimeout(timer.current);
    const ids = held.current;
    held.current = [];
    setHeldIds([]);
    return ids;
  }, []);

  const flush = useCallback(
    (reason?: string) => {
      for (const id of release()) commitRef.current(id, reason);
    },
    [release],
  );

  const discard = useCallback(
    (ids: Id[]) => {
      flush();
      held.current = ids;
      setHeldIds(ids);
      timer.current = window.setTimeout(() => flush(), UNDO_WINDOW_MS);
    },
    [flush],
  );

  useEffect(() => flush, [flush]);

  return { heldIds, discard, undo: release, flush };
}
