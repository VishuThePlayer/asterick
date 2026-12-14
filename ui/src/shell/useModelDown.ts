import type { MouseEvent } from "react";

import type { AutopilotChannelName } from "../api";
import { writerDownWords } from "../x/cardNotice";
import { useAutopilot, useServiceStatus } from "../x/hooks";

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
 * Why nothing can be written for a channel now, or null while something can: the channel's own route as the server
 * reads it (`writer_down`), so replies written through Relay are not called down because the local model is off. A
 * server that does not say falls back to the local model's state.
 */
export function useWriterDown(channel: AutopilotChannelName): string | null {
  const pilot = useAutopilot().data?.[channel];
  const localDown = useModelDown();
  if (pilot && pilot.writer_down !== undefined) return pilot.writer_down ? writerDownWords(pilot.writer_down) : null;
  return localDown ? "The model is not connected" : null;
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
export function useWriterGate(channel: AutopilotChannelName = "replies") {
  const why = useWriterDown(channel);
  const down = why !== null;
  return <E extends MouseEvent>(onClick: (event: E) => void) => ({
    "aria-disabled": down || undefined,
    title: why ? `${why}: nothing can be written` : undefined,
    onClick: (event: E) => {
      if (down) return;
      onClick(event);
    },
  });
}
