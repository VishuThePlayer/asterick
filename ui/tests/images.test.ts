// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentEvent } from "../src/api.ts";
import { failureView } from "../src/chat/parts/imageFailure.ts";
import { clock, downloadName, elapsedMs, imageFromStored, imageReducer, imageVersions, ratioOf, stageText, typicalText, type ImageFailure } from "../src/chat/parts/imageReducer.ts";
import { promptTint } from "../src/chat/parts/promptTint.ts";
import { applyEvent, toTurns, type Part } from "../src/chat/turns.ts";

const started: AgentEvent = { type: "image_started", id: "ev1", call_id: "call1", prompt: "a fox in snow", aspect: "16:9", count: 1, started_at: "2026-12-14T10:00:00Z", typical_ms: 41_000, source: "chip" };
const fold = (events: AgentEvent[]) => events.reduce<Part[]>((parts, event) => applyEvent(parts, event), []);

test("the reducer walks started, stages, done", () => {
  const parts = fold([
    started,
    { type: "image_stage", id: "ev1", stage: "sending", at: "2026-12-14T10:00:01Z" },
    { type: "image_stage", id: "ev1", stage: "drawing", at: "2026-12-14T10:00:03Z" },
    // A late stage never moves it back.
    { type: "image_stage", id: "ev1", stage: "sending", at: "2026-12-14T10:00:04Z" },
    { type: "image_stage", id: "other", stage: "fetching", at: "2026-12-14T10:00:04Z" },
  ]);
  const card = parts[0];
  assert.ok(card?.kind === "image");
  assert.equal(card.id, "call1");
  assert.equal(card.stage, "drawing");
  assert.equal(card.status, "running");
  const done = applyEvent(parts, { type: "image_done", id: "ev1", images: [{ image_id: "img_12", width: 1344, height: 768, tiny: "data:image/webp;base64,AA" }] });
  assert.ok(done[0]?.kind === "image" && done[0].status === "done" && done[0].images[0]?.imageId === "img_12");
});

test("a request held for a free Gemini tab says so after Sending, then moves on to drawing and fetching", () => {
  const parts = fold([
    started,
    { type: "image_stage", id: "ev1", stage: "sending", at: "2026-12-14T10:00:01Z" },
    { type: "image_stage", id: "ev1", stage: "queued", at: "2026-12-14T10:00:02Z", ahead: 0 },
  ]);
  const card = parts[0] as ImagePartLike;
  assert.equal(card.stage, "queued");
  assert.equal(stageText(card.stage, card.ahead), "Waiting for a free Gemini tab");
  const moved = fold([
    started,
    { type: "image_stage", id: "ev1", stage: "sending", at: "2026-12-14T10:00:01Z" },
    { type: "image_stage", id: "ev1", stage: "queued", at: "2026-12-14T10:00:02Z" },
    { type: "image_stage", id: "ev1", stage: "sending", at: "2026-12-14T10:00:20Z" },
    { type: "image_stage", id: "ev1", stage: "drawing", at: "2026-12-14T10:00:22Z" },
    // Once Gemini draws, a stale "queued" is not a step back.
    { type: "image_stage", id: "ev1", stage: "queued", at: "2026-12-14T10:00:23Z" },
    { type: "image_stage", id: "ev1", stage: "fetching", at: "2026-12-14T10:00:40Z" },
  ]);
  assert.equal((moved[0] as ImagePartLike).stage, "fetching");
  assert.equal(stageText("drawing", null), "Gemini is drawing");
});

type ImagePartLike = { stage: "queued" | "sending" | "drawing" | "fetching" | "saving"; ahead: number | null };

test("the reducer walks started to failed, and its tool row is not drawn", () => {
  const parts = fold([started, { type: "tool_started", id: "call1", name: "generate_image", arguments: "{}" }, { type: "image_failed", id: "ev1", code: "refused", message: "no", detail: "I can't draw that. It breaks a rule." }]);
  assert.equal(parts.length, 1);
  assert.ok(parts[0]?.kind === "image" && parts[0].status === "failed" && parts[0].failure?.code === "refused");
  assert.deepEqual(imageReducer(parts, { type: "text_delta", text: "x" }), parts);
});

test("a stored call and its small result rebuild the card; a call with no result was interrupted", () => {
  const args = JSON.stringify({ prompt: "a fox", aspect: "4:5", count: 2, version_of: "call0", source: "tool" });
  const result = JSON.stringify({ images: [{ id: "img_3", width: 800, height: 1000 }], missing: [{ code: "timeout", message: "late" }], note: "shown to the user" });
  const card = imageFromStored("call9", args, result, "2026-12-14T10:00:00Z");
  assert.equal(card.status, "done");
  assert.deepEqual(card.images, [{ imageId: "img_3", width: 800, height: 1000, tiny: null }]);
  assert.equal(card.missing[0]?.code, "timeout");
  assert.equal(card.versionOf, "call0");
  assert.equal(imageFromStored("c", args, JSON.stringify({ error: { code: "quota", message: "limit", retry_at: "2026-12-14T18:40:00Z" } }), null).failure?.retryAt, "2026-12-14T18:40:00Z");
  assert.equal(imageFromStored("c", args, undefined, null).status, "failed");
  const turns = toTurns([
    { role: "user", content: "a fox" },
    { role: "assistant", content: "", tool_calls: [{ id: "call9", name: "generate_image", arguments: args }] },
    { role: "tool", tool_call_id: "call9", content: result },
  ] as never);
  const reply = turns[1];
  assert.ok(reply?.role === "assistant" && reply.parts.length === 1 && reply.parts[0]?.kind === "image");
});

test("a card rebuilt mid-run shows the true elapsed time", () => {
  const now = new Date("2026-12-14T10:00:42Z").getTime();
  assert.equal(clock(elapsedMs("2026-12-14T10:00:00Z", now)), "0:42");
  assert.equal(clock(725_000), "12:05");
  assert.equal(elapsedMs(null, now), 0);
  assert.equal(typicalText(40_400), "usually about 40 s");
  assert.equal(typicalText(null), null);
  assert.equal(stageText("queued", 1), "Queued, 1 ahead");
  assert.equal(stageText("drawing", null), "Gemini is drawing");
  assert.deepEqual(ratioOf("16:9"), [16, 9]);
  assert.deepEqual(ratioOf("bad"), [1, 1]);
  assert.equal(downloadName("A fox, in the SNOW!", "img_12", "image/jpeg"), "a-fox-in-the-snow-img_12.jpg");
});

test("promptTint is the same for the same prompt, muted, and never in the blue-violet band", () => {
  assert.deepEqual(promptTint("a fox in snow"), promptTint("  A fox in snow "));
  assert.notDeepEqual(promptTint("a fox in snow"), promptTint("a city at night"));
  for (const prompt of ["one", "two", "three", "lighthouse", "neon", "x", "a very long prompt about a sunset"]) {
    const tint = promptTint(prompt, true);
    assert.ok(tint.fields.length >= 3 && tint.fields.length <= 4);
    for (const field of tint.fields) {
      assert.ok(field.hue < 225 || field.hue > 300, `${prompt}: ${field.hue}`);
      assert.ok(field.saturation <= 34);
      assert.ok(field.duration >= 14 && field.duration <= 20);
    }
  }
});

const failure = (code: string, extra: Partial<ImageFailure> = {}): ImageFailure => ({ code, message: "", action: null, retryAt: null, chatUrl: null, detail: null, sent: null, at: null, ...extra });

test("each failure code has its own sentence and buttons", () => {
  const refused = failureView(failure("refused", { detail: "I can't make that. It is against the rules." }));
  assert.equal(refused.title, "Gemini would not draw this.");
  assert.equal(refused.quote, "I can't make that.");
  assert.deepEqual(refused.actions, ["edit_prompt"]);
  assert.match(failureView(failure("quota", { retryAt: "2026-12-14T18:40:00Z" })).title, /limit is reached until/);
  assert.deepEqual(failureView(failure("quota", { retryAt: "2026-12-14T18:40:00Z" })).actions, ["try_at", "dismiss"]);
  const captcha = failureView(failure("captcha"));
  assert.ok(captcha.paused && captcha.actions.includes("open_tab") && !captcha.actions.includes("draw_now"));
  const cleared = failureView(failure("captcha"), null, true);
  assert.ok(!cleared.paused && cleared.actions.includes("draw_now"));
  assert.equal(failureView(failure("timeout")).title, "Still nothing after 4 minutes.");
  assert.equal(failureView(failure("no_image", { detail: "Which fox?" })).quote, "Which fox?");
  assert.deepEqual(failureView(failure("image_unreadable", { chatUrl: "https://gemini.google.com/u/1/app/x" })).actions, ["open_gemini", "try_again"]);
  assert.equal(failureView(failure("bad_file")).title, "Gemini sent something that is not a picture.");
  assert.deepEqual(failureView(failure("not_logged_in")).actions, ["open_gemini", "retry"]);
  assert.match(failureView(failure("comma_offline")).title, /Comma is not connected/);
  const cancelled = failureView(failure("cancelled", { sent: true, at: new Date("2026-12-14T10:00:18Z").getTime() }), "2026-12-14T10:00:00Z");
  assert.equal(cancelled.title, "Cancelled after 0:18.");
  assert.equal(cancelled.body, "This used one request.");
  assert.deepEqual(failureView(failure("anything", { message: "Boom" })), { title: "Boom", body: null, quote: null, actions: ["try_again"], paused: false });
});

test("Regenerate makes the next version of the first card", async () => {
  const { imageVersions } = await import("../src/chat/parts/imageReducer.ts");
  const make = (id: string, versionOf: string | null) => ({ ...imageFromStored(id, JSON.stringify({ prompt: "p", version_of: versionOf }), JSON.stringify({ images: [{ id: `img_${id}`, width: 1, height: 1 }] }), null) });
  const parts = [make("a", null), make("b", "a"), make("c", "b"), make("d", null)];
  const versions = imageVersions(parts);
  assert.deepEqual(versions.get("c")?.versions.map((part) => part.id), ["a", "b", "c"]);
  assert.equal(versions.get("c")?.index, 2);
  assert.equal(versions.get("d")?.versions.length, 1);
});

test("a failed call's stored result is read after its error prefix; a stored cancel keeps the server's sentence", async () => {
  const { imageFromStored: stored } = await import("../src/chat/parts/imageReducer.ts");
  const refused = stored("c1", JSON.stringify({ prompt: "p" }), 'error: {"error":{"code":"refused","message":"no","detail":"I will not draw that."}}', null);
  assert.equal(refused.failure?.code, "refused");
  assert.equal(refused.failure?.detail, "I will not draw that.");
  const cancelled = stored("c2", JSON.stringify({ prompt: "p" }), 'error: {"error":{"code":"cancelled","message":"Cancelled after 0:18. This used one request."}}', null);
  const view = failureView(cancelled.failure!);
  assert.equal(view.title, "Cancelled after 0:18.");
  assert.equal(view.body, "This used one request.");
});

test("Stop mid-draw says how long it ran; pictures from an answer come back from the reply's ids", async () => {
  const { endRunning } = await import("../src/chat/parts/imageReducer.ts");
  const parts = fold([started, { type: "image_stage", id: "ev1", stage: "drawing", at: "2026-12-14T10:00:03Z" }]);
  const ended = endRunning(parts, true, new Date("2026-12-14T10:00:18Z").getTime());
  assert.ok(ended[0]?.kind === "image" && ended[0].status === "failed");
  assert.equal(failureView(ended[0].failure!, ended[0].startedAt).title, "Cancelled after 0:18.");
  assert.equal(failureView(ended[0].failure!, ended[0].startedAt).body, "This used one request.");
  const lost = endRunning(parts, false, Date.now());
  assert.ok(lost[0]?.kind === "image" && lost[0].failure?.code === "failed");
  const live = fold([{ type: "image_started", id: "answer-ab12", call_id: "", prompt: "", aspect: "1:1", count: 1, started_at: "2026-12-14T10:00:00Z", source: "answer" }]);
  assert.ok(live[0]?.kind === "image" && live[0].id === "answer-ab12" && live[0].source === "answer");
  const turns = toTurns([
    { role: "user", content: "draw a fox and tell me about it" },
    { role: "assistant", content: "Here it is.", tool_calls: [], reply: { model: "relay:gemini-web:Neon", tools: false, seconds: 9, images: ["img_7", "img_8"], notes: [{ code: "queued", text: "Waited." }] } },
  ] as never);
  const reply = turns[1];
  assert.ok(reply?.role === "assistant");
  assert.deepEqual(reply.parts.map((part) => part.kind), ["text", "image", "note"]);
  const card = reply.parts[1];
  assert.ok(card?.kind === "image" && card.source === "answer" && card.status === "done");
  assert.deepEqual(card.images.map((shot) => shot.imageId), ["img_7", "img_8"]);
});

test("one picture drawn twice, stored and live at once, is one version", () => {
  const card = imageFromStored("c1", JSON.stringify({ prompt: "a cat", aspect: "1:1", count: 1 }), undefined, null);
  const versions = imageVersions([card, { ...card }]);
  assert.equal(versions.get(card.id)?.versions.length, 1);
});
