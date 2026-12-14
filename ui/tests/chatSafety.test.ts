// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Message } from "../src/api.ts";
import { busyText, chatStateOf, daysLeft, deletedByText, goneText, trashedText } from "../src/chat/chatGone.ts";
import { cardsNotInTranscript, isQueuedCard, queuedCards, requestId } from "../src/chat/drawQueue.ts";
import { imagesFromAnswer, type ImagePart } from "../src/chat/parts/imageReducer.ts";
import { toTurns, type Part } from "../src/chat/turns.ts";

const day = (iso: string) => iso.slice(0, 10);

test("a trashed chat offers Restore; purged, never there and a failure each say their own thing", () => {
  const deleted = chatStateOf({ status: 410, code: "deleted", body: { code: "deleted", title: "draw a fox", deleted_at: "2026-12-14T11:13:17Z", purge_at: "2027-01-13T11:13:17Z" } });
  assert.deepEqual(deleted, { kind: "deleted", title: "draw a fox", deletedAt: "2026-12-14T11:13:17Z", purgeAt: "2027-01-13T11:13:17Z" });
  assert.equal(goneText(deleted, day), "This chat was moved to Trash on 2026-12-14. It is kept until 2027-01-13.");
  const purged = chatStateOf({ status: 410, code: "purged", body: { code: "purged", deleted_at: "2026-12-14T11:13:17Z" } });
  assert.equal(goneText(purged, day), "This chat was deleted and can no longer be restored.");
  assert.equal(goneText(chatStateOf({ status: 404, message: "session 5 does not exist" }), day), "There is no conversation at this address.");
  const network = chatStateOf(new TypeError("Failed to fetch"));
  assert.equal(network.kind, "failed");
  assert.equal(goneText(network, day), "Could not read this conversation: Failed to fetch");
});

test("the trash toast, the Trash page and a refused delete speak in sentences", () => {
  assert.equal(trashedText("draw a fox", 27), 'Chat "draw a fox" moved to Trash.');
  assert.equal(trashedText(null, 27), 'Chat "Chat 27" moved to Trash.');
  assert.ok(trashedText("x".repeat(80), 1).includes("…\" moved"));
  assert.equal(busyText("drawing"), "Drawing a picture. Stop it to delete this chat.");
  assert.equal(busyText("answering"), "Still answering. Stop it to delete this chat.");
  assert.equal(deletedByText("show"), "show mode");
  assert.equal(deletedByText("local"), "this laptop");
  const now = new Date("2026-12-14T12:00:00Z").getTime();
  assert.equal(daysLeft("2027-01-13T11:13:17Z", now), 30);
  assert.equal(daysLeft("2026-12-01T00:00:00Z", now), 0);
});

test("a picture asked for while the chat is busy shows at once, queued, in the order asked", () => {
  const queue = [
    { id: `queued-${requestId()}`, ask: { prompt: "a fox", aspect: "16:9" }, at: "2026-12-14T11:12:09Z" },
    { id: `queued-${requestId()}`, ask: { prompt: "an owl" }, at: "2026-12-14T11:12:20Z" },
  ];
  assert.notEqual(queue[0]?.id, queue[1]?.id);
  const cards = queuedCards(queue, true);
  assert.deepEqual(cards.map((card) => [card.prompt, card.stage, card.ahead, card.status]), [
    ["a fox", "queued", 1, "running"],
    ["an owl", "queued", 2, "running"],
  ]);
  assert.equal(queuedCards(queue, false)[0]?.ahead, 0);
  assert.ok(cards.every((card) => isQueuedCard(card.id)));
});

const card = (id: string, source: ImagePart["source"], images: string[] = []): ImagePart => ({
  ...imagesFromAnswer(images, null),
  id,
  eventId: id,
  source,
  status: images.length ? "done" : "failed",
});

test("a finished run's card stays until the transcript holds its picture", () => {
  const parts: Part[] = [{ kind: "text", text: "Here." }, card("answer-live1", "answer", ["img_a"]), card("call_9", "tool", ["img_b"])];
  // The transcript was read before the picture was stored: both cards stay.
  assert.equal(cardsNotInTranscript(parts, []).length, 2);
  const stored: Message[] = [
    { role: "user", content: "draw" },
    { role: "assistant", content: "Here.", tool_calls: [{ id: "call_9", name: "generate_image", arguments: "{}" }], pictures: { ids: ["img_a"] } },
    { role: "tool", tool_call_id: "call_9", content: "{}" },
  ];
  assert.deepEqual(cardsNotInTranscript(parts, stored), []);
  // An answer whose pictures all failed is held by its failed card on the step.
  const failed: Message[] = [{ role: "assistant", content: "", tool_calls: [], pictures: { ids: [], missing: [{ code: "image_unreadable", message: "Gone." }] } }];
  assert.deepEqual(cardsNotInTranscript([card("answer-x", "answer")], failed), []);
});

test("pictures drawn in an answer come back where they were drawn, with their own failure", () => {
  const turns = toTurns([
    { role: "user", content: "draw a fox, then an owl" },
    { role: "assistant", content: "A fox:", tool_calls: [{ id: "c1", name: "generate_image", arguments: '{"prompt":"owl","source":"tool"}' }], pictures: { ids: ["img_fox"] } },
    { role: "tool", tool_call_id: "c1", content: '{"images":[{"id":"img_owl","width":4,"height":4}]}' },
    { role: "assistant", content: "And one more:", tool_calls: [], pictures: { ids: [], missing: [{ code: "image_unreadable", message: "Gemini drew it but the picture could not be fetched." }] }, reply: { model: "comma:gemini-web:Neon", tools: true, seconds: 40, images: ["img_fox"] } },
  ] as never);
  const reply = turns[1];
  assert.ok(reply?.role === "assistant");
  const shown = reply.parts.map((part) => (part.kind === "image" ? `${part.source}:${part.status}:${part.images.map((shot) => shot.imageId).join(",")}` : part.kind));
  // Request order: the answer's fox, the tool's owl, then the failed one; the footer's ids are not drawn twice.
  assert.deepEqual(shown, ["text", "answer:done:img_fox", "tool:done:img_owl", "text", "answer:failed:"]);
  const failed = reply.parts.at(-1);
  assert.ok(failed?.kind === "image" && failed.failure?.message === "Gemini drew it but the picture could not be fetched.");
});

test("a draw past its usual time says so, so quiet never looks stuck", async () => {
  const { slowText } = await import("../src/chat/parts/imageReducer.ts");
  assert.equal(slowText(30_000, 41_000, "drawing"), null);
  assert.equal(slowText(68_000, 41_000, "drawing"), "Taking longer than usual (usually about 41 s)");
  assert.equal(slowText(68_000, null, "sending"), "Taking longer than usual (usually about 40 s)");
  assert.equal(slowText(300_000, null, "queued"), null, "waiting its turn is not slow");
});
