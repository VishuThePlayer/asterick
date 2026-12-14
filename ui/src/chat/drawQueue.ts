// Picture requests made while the chat is busy wait here, in the order asked, each shown at once as
// its own placeholder card ("Queued, 1 ahead"), so cards keep request order, not finish order.
// Kept free of views so node's test runner can load it.
import type { ImageAsk, Message } from "../api";
import { IMAGE_TOOL, type ImagePart } from "./parts/imageReducer.ts";
import type { Part } from "./turns";

export type QueuedDraw = { id: string; ask: ImageAsk; at: string };

let made = 0;

/** A client id for one picture request: a repeat of it watches the draw already running. */
export function requestId(now = Date.now()): string {
  made += 1;
  return `draw-${now.toString(36)}-${made}`;
}

export const isQueuedCard = (id: string) => id.startsWith("queued-");

/** The placeholder card of each waiting request; the one running now counts as ahead. */
export function queuedCards(queue: QueuedDraw[], running: boolean): ImagePart[] {
  return queue.map((queued, index) => ({
    kind: "image",
    id: queued.id,
    eventId: queued.id,
    prompt: queued.ask.prompt,
    aspect: queued.ask.aspect ?? "1:1",
    count: queued.ask.count ?? 1,
    status: "running",
    stage: "queued",
    stageAt: queued.at,
    ahead: index + (running ? 1 : 0),
    startedAt: queued.at,
    typicalMs: null,
    images: [],
    missing: [],
    failure: null,
    fromImage: queued.ask.from_image ?? null,
    versionOf: queued.ask.version_of ?? null,
    source: "chip",
  }));
}

/** The picture call ids and picture ids the stored transcript holds. */
function storedPictures(messages: Message[]): { calls: Set<string>; images: Set<string>; failedAnswers: number } {
  const calls = new Set<string>();
  const images = new Set<string>();
  let failedAnswers = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.tool_calls ?? []) if (call.name === IMAGE_TOOL) calls.add(call.id);
    for (const id of message.pictures?.ids ?? []) images.add(id);
    for (const id of message.reply?.images ?? []) images.add(id);
    if (message.pictures && message.pictures.ids.length === 0) failedAnswers += 1;
  }
  return { calls, images, failedAnswers };
}

/**
 * The picture cards of a finished run that the reloaded transcript does not hold yet. The live card
 * is dropped only once its picture is in the transcript; until then it stays, so a card never just vanishes.
 */
export function cardsNotInTranscript(parts: Part[], messages: Message[]): ImagePart[] {
  const stored = storedPictures(messages);
  let failedAnswers = stored.failedAnswers;
  return parts.filter((part): part is ImagePart => {
    if (part.kind !== "image") return false;
    if (part.source !== "answer") return !stored.calls.has(part.id);
    if (part.images.length) return !part.images.every((shot) => stored.images.has(shot.imageId));
    // An answer whose pictures all failed is kept as a failed card on its step.
    if (failedAnswers > 0) {
      failedAnswers -= 1;
      return false;
    }
    return true;
  });
}
