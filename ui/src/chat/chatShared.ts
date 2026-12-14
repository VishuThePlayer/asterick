// What every card in one chat can see of the others and do in it: artifact versions, the chat's pictures, sending a
// message or a drawing request, and the side pane. Provided by the chat page; cards outside it get the empty value.
import { createContext, useContext } from "react";

import type { ImageAsk, Thinking } from "../api";
import type { Part } from "./turns";
import type { Artifact, ArtifactVersions } from "./parts/artifact";
import type { ImagePart, ImageShot, ImageVersions } from "./parts/imageReducer";

export type ChatShared = {
  session: number | null;
  artifacts: Map<string, ArtifactVersions>;
  /** Every finished picture in the chat, in order, for the lightbox. */
  gallery: { shot: ImageShot; part: ImagePart }[];
  images: Map<string, ImageVersions>;
  /** A reply is being written: actions that start a run wait. */
  running: boolean;
  ask: (text: string) => void;
  /** The newest reply's parts and a way to ask its question again (with another thinking level); null while a run is in flight. */
  newest: { parts: Part[]; again: (thinking?: Thinking) => void } | null;
  draw: (ask: ImageAsk) => void;
  /** Shows an artifact's preview in the side pane; null closes it. */
  openPane: (artifact: Artifact | null) => void;
};

export const EMPTY_SHARED: ChatShared = {
  session: null,
  artifacts: new Map(),
  gallery: [],
  images: new Map(),
  running: false,
  ask: () => undefined,
  newest: null,
  draw: () => undefined,
  openPane: () => undefined,
};

export const ChatSharedContext = createContext<ChatShared>(EMPTY_SHARED);

export const useChatShared = () => useContext(ChatSharedContext);
