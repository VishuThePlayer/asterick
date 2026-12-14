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

test("a finished process call reloads the chat's list; other calls and starts do not", async () => {
  const { touchesProcesses } = await import("../src/chat/processes.ts");
  const names = new Map([["p1", "start_process"], ["r1", "read_file"]]);
  assert.equal(touchesProcesses({ type: "tool_finished", id: "p1", ok: true, output: "started" }, names), true);
  assert.equal(touchesProcesses({ type: "tool_finished", name: "stop_process", ok: true }), true);
  assert.equal(touchesProcesses({ type: "tool_finished", name: "process_status", ok: true }), true);
  assert.equal(touchesProcesses({ type: "tool_finished", id: "r1", ok: true }, names), false);
  assert.equal(touchesProcesses({ type: "tool_started", id: "p1", name: "start_process" }, names), false);
});

test("the process list polls while the chat's run is live, even empty, and waits when idle and empty", async () => {
  const { processPollMs } = await import("../src/chat/processes.ts");
  const live = { id: "1", name: "dev", command: "npm run dev", url: null, ended: false, started_at: 0, tail: "" };
  assert.equal(processPollMs([], true), 5_000);
  assert.equal(processPollMs(undefined, true), 5_000);
  assert.equal(processPollMs([], false), false);
  assert.equal(processPollMs([{ ...live, ended: true }], false), false);
  assert.equal(processPollMs([live], false), 5_000);
});
