// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { actionCard, AISTUDIO_APP, driftText, GEMINI_APP, noteReducer, pictureLink, watchesNeon } from "../src/chat/parts/notes.ts";
import { imageReducer } from "../src/chat/parts/imageReducer.ts";
import { applyEvent, toTurns } from "../src/chat/turns.ts";

test("a note is one line per code under the answer, and stored notes come back after a reload", () => {
  let parts = applyEvent([], { type: "note", code: "thinking_unset", text: "Thinking: High was not available." });
  parts = noteReducer(parts, { type: "note", code: "thinking_unset", text: "newer" });
  assert.deepEqual(parts, [{ kind: "note", code: "thinking_unset", text: "newer" }]);
  const turns = toTurns([
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello", tool_calls: [], reply: { model: "relay:gemini-web:Neon", tools: false, seconds: 3, notes: [{ code: "model_downgraded", text: "Answered by Fast." }] } },
  ]);
  const reply = turns[1];
  assert.ok(reply?.role === "assistant");
  assert.deepEqual(reply.parts.at(-1), { kind: "note", code: "model_downgraded", text: "Answered by Fast." });
});

test("typed failures become action cards; a plain error stays a line", () => {
  const plain = { message: "boom", code: null, action: null, retryAt: null, choices: [] };
  assert.equal(actionCard(plain), null);
  const signIn = actionCard({ ...plain, action: "sign_in", code: "not_logged_in" });
  assert.ok(signIn?.buttons.some((button) => button.kind === "link" && button.href.startsWith("https://gemini.google.com/")));
  assert.equal(actionCard({ ...plain, action: "captcha" })?.banner, true);
  const pick = actionCard({ ...plain, action: "pick_model", message: "Gemini has no model 'Neon' today.", choices: ["Fast", "Thinking"] });
  assert.deepEqual(pick?.buttons.map((button) => (button.kind === "model" ? button.model : "")), ["comma:gemini-web:Fast", "comma:gemini-web:Thinking"]);
  assert.match(actionCard({ ...plain, action: "start_comma" })?.title ?? "", /Open Edge/);
  assert.match(actionCard({ ...plain, action: "wait", retryAt: "2026-12-14T18:40:00Z" })?.body ?? "", /try again at/);
});

test("the drift banner names what broke, and only when something did", () => {
  assert.equal(driftText({ ok: true, missing: [], drift: [], checked_at: null }), null);
  assert.equal(driftText(null), null);
  assert.equal(driftText({ ok: false, missing: ["send"], drift: [{ note: "stream-indicator:absent", count: 3 }], checked_at: null }), "Gemini's page changed: the send button, the answer's progress indicator. Neon is degraded.");
  assert.ok(watchesNeon("auto") && watchesNeon("relay:gemini-web:Neon") && watchesNeon("comma:gemini-web:Neon") && !watchesNeon("relay:claude:sonnet"));
});

test("a batch question keeps every file for the one card", () => {
  const files = [{ path: "src/App.tsx", exists: true, added: 3, removed: 1, diff: "@@\n-a\n+b" }, { path: "src/new.css", exists: false, added: 4, removed: 0, diff: "" }];
  const parts = applyEvent([], { type: "permission_asked", id: "q1", tool: "write_file", summary: "Save 2 files", detail: "", choices: ["once", "deny"], warning: null, files });
  assert.ok(parts[0]?.kind === "permission");
  assert.deepEqual(parts[0].files, files);
});

test("the Build note stays a line (it carries the Switch to Files action) and folder notes become the card", async () => {
  const { noteParts, BUILD_SWITCH } = await import("../src/chat/parts/notes.ts");
  const parts = noteParts([
    { code: BUILD_SWITCH, text: "Build is set to Artifact, so nothing in the folder was changed. Switch Build to Files to let it edit the project." },
    { code: "no_folder", text: "No working folder is set." },
  ]);
  assert.deepEqual(parts.map((part) => part.kind), ["no_folder", "note"]);
  assert.equal((parts[1] as { code: string }).code, "build_switch");
});

test("a cooldown counts down and tries once by itself; a limit names its time and the models that can answer", () => {
  const plain = { message: "Gemini failed a moment ago.", code: "backoff", action: "wait" as const, retryAt: null, choices: [] };
  const now = Date.parse("2026-12-14T18:00:00Z");
  const cool = actionCard({ ...plain, retryAt: "2026-12-14T18:00:41Z" }, now);
  assert.equal(cool?.title, "Gemini cools down");
  assert.equal(cool?.countdown, "2026-12-14T18:00:41Z");
  assert.equal(cool?.autoRetry, true);
  // No Retry before zero; Sonnet now is the way out.
  assert.deepEqual(cool?.buttons.map((button) => button.kind), ["model"]);
  // With no time to count to it is the plain card.
  const bare = actionCard(plain, now);
  assert.equal(bare?.countdown, undefined);
  assert.deepEqual(bare?.buttons.map((button) => button.kind), ["retry"]);
  const limit = actionCard({ ...plain, code: "hourly_cap", message: "Neon's hourly cap is used.", retryAt: "2026-12-14T18:40:00Z" }, now);
  assert.match(limit?.title ?? "", /^Neon is at its limit until /);
  assert.deepEqual(limit?.buttons.flatMap((button) => (button.kind === "model" ? [button.model] : [])), ["comma:gemini-web:Hydrogen", "relay:claude:sonnet"]);
});

test("a stall offers Try again and the next model on the route", () => {
  const stalled = { message: "Gemini did not start answering.", code: "stalled", action: "wait_or_switch" as const, retryAt: null, choices: ["relay:claude:sonnet"] };
  const card = actionCard(stalled);
  assert.equal(card?.body, "Nothing was lost; your message is kept.");
  assert.deepEqual(card?.buttons.map((button) => button.label), ["Try again", "Try on Sonnet"]);
});

test("a picture's Open link follows the site that drew it", () => {
  const studio = "https://aistudio.google.com/prompts/abc";
  assert.deepEqual(pictureLink("comma:aistudio:gemini-nano-banana-3", studio), { label: "Open in AI Studio", href: studio });
  assert.deepEqual(pictureLink("comma:aistudio:gemini-3.1-flash-image", null), { label: "Open in AI Studio", href: AISTUDIO_APP });
  // A kept AI Studio chat says so even when the model is not known (a failure read back from the log).
  assert.equal(pictureLink(null, studio).label, "Open in AI Studio");
  // Gemini web pictures are as they were.
  assert.deepEqual(pictureLink("comma:gemini-web", null), { label: "Open Gemini", href: GEMINI_APP });
  assert.deepEqual(pictureLink(null, "https://gemini.google.com/u/1/app/x"), { label: "Open Gemini", href: "https://gemini.google.com/u/1/app/x" });
  // The failure event's model reaches the card.
  const started = { type: "image_started", id: "ev1", call_id: "c1", prompt: "a fox", aspect: "1:1", count: 1, started_at: "2026-12-15T10:00:00Z", typical_ms: null, source: "chip" } as const;
  const parts = imageReducer(imageReducer([], started), { type: "image_failed", id: "ev1", code: "not_logged_in", message: "Signed out.", model: "comma:aistudio:gemini-nano-banana-3" });
  const card = parts[0];
  assert.ok(card?.kind === "image" && card.failure?.model === "comma:aistudio:gemini-nano-banana-3");
});
