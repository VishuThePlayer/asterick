import type { MouseEvent } from "react";

import { useServiceStatus } from "../x/hooks";

/** Said on hover and focus of anything that needs the model while it is down. */
export const MODEL_DOWN_REASON = "The model is not connected: nothing can be written";

/**
 * True while the server says the model is not connected: the same reading the sidebar's service line shows (the
 * shared `["status"]` query, so no new poll). Unknown is not down.
 */
export function useModelDown(): boolean {
  return useServiceStatus().data?.model === false;
}

/**
 * True while no chat step can answer: the local model is down and no cloud step has a key. A server that does not
 * say (no `chat` field) falls back to the local model's state.
 */
export function useChatDown(): boolean {
  const status = useServiceStatus().data;
  return (status?.chat ?? status?.model) === false;
}

/**
 * For a control that needs the model: while it is down the control stays focusable and says why (`aria-disabled`
 * and a `title`, not `disabled`), and its click does nothing.
 */
export function useWriterGate() {
  const down = useModelDown();
  return <E extends MouseEvent>(onClick: (event: E) => void) => ({
    "aria-disabled": down || undefined,
    title: down ? MODEL_DOWN_REASON : undefined,
    onClick: (event: E) => {
      if (down) return;
      onClick(event);
    },
  });
}
