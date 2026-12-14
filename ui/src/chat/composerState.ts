// What the composer holds besides its words, per chat: the Image chip and its ratio, pictures attached for the next
// message ("Use in next message"), and text put back into the box ("Edit prompt"). A small store, so the chips, the
// picture cards and the page share it without threading props through the thread.
import { useSyncExternalStore } from "react";

import type { ImageAsk } from "../api";

export type ComposerExtras = {
  /** The Image chip is on: the message is a drawing request, with no chat-model step. */
  image: boolean;
  aspect: string;
  /** Picture ids for the next message. */
  attachments: string[];
  /** Words to put in the box; `key` changes each time so the same words can be put back twice. */
  fill: { text: string; key: number } | null;
};

const EMPTY: ComposerExtras = { image: false, aspect: "1:1", attachments: [], fill: null };
/** The new-chat page has no session yet: it keys as 0. */
const keyOf = (session: number | null) => session ?? 0;

const state = new Map<number, ComposerExtras>();
const listeners = new Set<() => void>();

export function composerExtras(session: number | null): ComposerExtras {
  return state.get(keyOf(session)) ?? EMPTY;
}

export function setComposerExtras(session: number | null, change: Partial<ComposerExtras> | ((was: ComposerExtras) => Partial<ComposerExtras>)) {
  const was = composerExtras(session);
  const next = { ...was, ...(typeof change === "function" ? change(was) : change) };
  state.set(keyOf(session), next);
  for (const listener of listeners) listener();
}

/**
 * What the new-chat page sends first: with the Image chip on (held for the chat that does not exist yet, like the
 * folder chip), a drawing request; otherwise the message. The held chip is turned off once it is used.
 */
export function firstSend(text: string): { draw: ImageAsk } | { ask: string } {
  const held = composerExtras(null);
  if (!held.image) return { ask: text };
  setComposerExtras(null, { image: false, attachments: [] });
  return { draw: { prompt: text, aspect: held.aspect } };
}

let fills = 0;
/** Puts words back in the box (Edit prompt), replacing what is there. */
export const fillComposer = (session: number | null, text: string) => setComposerExtras(session, { fill: { text, key: (fills += 1) } });

/** Attaches a picture to the next message, once. */
export const attachImage = (session: number | null, image: string) =>
  setComposerExtras(session, (was) => ({ attachments: was.attachments.includes(image) ? was.attachments : [...was.attachments, image] }));

export function useComposerExtras(session: number | null): ComposerExtras {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => composerExtras(session),
  );
}
