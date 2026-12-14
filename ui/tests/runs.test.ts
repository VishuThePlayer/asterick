// Run with `node --test ui/tests/`. The event fold of a run, with no React around it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { foldRun, type Live } from "../src/chat/runFold.ts";

const sent: Live = { user: "hi", parts: [], error: null, failure: null, drawing: null, stored: false, before: null, quietSince: "2026-12-14T10:00:00Z", token: 1 };
const at = { now: "2026-12-14T10:00:05Z", replaying: false };

test("started says where the run begins and does not mean a model took it", () => {
  const run = foldRun(sent, { type: "started", before: 7 }, at);
  assert.equal(run.before, 7);
  assert.equal(run.stored, false);
  assert.equal(foldRun(run, { type: "started", before: 7 }, at), run);
});

test("attached starts the card over from the server's head, keeping what the page asked", () => {
  const drawing = { ...sent, drawing: { prompt: "a cat", aspect: "1:1" }, parts: [{ kind: "text" as const, text: "old" }] };
  const run = foldRun(drawing, { type: "attached", user: "hi", before: 3, started_at: at.now, quiet_since: "2026-12-14T09:59:00Z" }, at);
  assert.deepEqual([run.before, run.stored, run.parts.length, run.quietSince, run.drawing?.prompt], [3, true, 0, "2026-12-14T09:59:00Z", "a cat"]);
});

test("words are folded, mark the run stored and reset the quiet unless replayed", () => {
  const run = foldRun(sent, { type: "text_delta", text: "Hel" }, at);
  assert.deepEqual([run.stored, run.quietSince, run.parts], [true, at.now, [{ kind: "text", text: "Hel" }]]);
  const replayed = foldRun(sent, { type: "text_delta", text: "lo" }, { ...at, replaying: true });
  assert.equal(replayed.quietSince, sent.quietSince);
});

test("an error keeps the parts and says what failed; finished leaves the card as it is", () => {
  const words = foldRun(sent, { type: "text_delta", text: "Hi" }, at);
  const failed = foldRun(words, { type: "error", message: "no key is ready", code: "no_key" }, at);
  assert.equal(failed.error, "no key is ready");
  assert.equal(failed.failure?.code, "no_key");
  assert.deepEqual(failed.parts, words.parts);
  assert.deepEqual(foldRun(words, { type: "finished" }, at).parts, words.parts);
});
