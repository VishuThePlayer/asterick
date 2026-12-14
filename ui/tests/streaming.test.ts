// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyEvent, waitFor, type Part } from "../src/chat/turns.ts";
import { noteParts, noteReducer } from "../src/chat/parts/notes.ts";
import { progressLine } from "../src/chat/parts/streaming.ts";
import type { AgentEvent } from "../src/api.ts";

const fold = (events: AgentEvent[], from: Part[] = []) => events.reduce(applyEvent, from);

test("Gemini web text shows as it arrives, after its status lines", () => {
  let parts = fold([{ type: "progress", stage: "queued", ahead: 2 }]);
  assert.equal(progressLine(parts), "Waiting for a Gemini tab (2 ahead)");
  assert.equal(waitFor(parts, 0), "start", "the status line is the wait, not an answer");
  parts = fold([{ type: "progress", stage: "answering" }], parts);
  assert.equal(progressLine(parts), "Answering");
  assert.equal(parts.length, 1, "one status line at a time");
  parts = fold([{ type: "text_delta", text: "Hel" }, { type: "text_delta", text: "lo" }], parts);
  assert.deepEqual(parts, [{ kind: "text", text: "Hello" }]);
  assert.equal(progressLine(parts), null);
});

test("a rewritten final answer swaps only this step's streamed words", () => {
  const earlier: Part[] = [{ kind: "text", text: "Step one. " }];
  const parts = fold([{ type: "text_delta", text: "draft" }, { type: "text_replace", replaced: "draft", text: "final answer" }], earlier);
  assert.deepEqual(parts, [{ kind: "text", text: "Step one. final answer" }]);
  // Nothing streamed to swap: the final text is added.
  const fresh = fold([{ type: "progress", stage: "sent" }, { type: "text_replace", replaced: "", text: "whole" }]);
  assert.deepEqual(fresh, [{ kind: "text", text: "whole" }]);
  // Words after a tool call are this step's; the earlier part keeps its own.
  const tool: Part = { kind: "tool", id: "t", name: "web_search", arguments: null, state: "done", output: "", sources: [], startedAt: null, ms: null };
  const after = fold([{ type: "text_delta", text: "x" }, { type: "text_replace", replaced: "x", text: "y" }], [{ kind: "text", text: "a" }, tool]);
  assert.deepEqual(after, [{ kind: "text", text: "a" }, tool, { kind: "text", text: "y" }]);
});

test("Comma's timings are kept with the reply, never drawn", () => {
  assert.deepEqual(noteReducer([], { type: "note", code: "timings", text: "total 900 ms" }), []);
  assert.deepEqual(noteParts([{ code: "timings", text: "total 900 ms" }, { code: "queued", text: "waited" }]), [{ kind: "note", code: "queued", text: "waited" }]);
});

test("the stage line counts from the send, says Gemini is slow after 30 s, and counts a cooldown down", async () => {
  const { stageLine, withProgress } = await import("../src/chat/parts/streaming.ts");
  const sent = withProgress([], "sent", null, null, "2026-12-14T18:00:00Z");
  // Answering after Sent keeps the clock of the send.
  const answering = withProgress(sent, "answering", null, null, "2026-12-14T18:00:01Z");
  const at = (iso: string) => Date.parse(iso);
  assert.deepEqual(stageLine(answering, at("2026-12-14T18:00:10Z")), { words: "Answering", since: "2026-12-14T18:00:00Z", until: null, slow: false });
  assert.equal(stageLine(answering, at("2026-12-14T18:00:31Z"))?.words, "Gemini is slow");
  const cooling = withProgress([], "cooldown", null, "2026-12-14T18:00:41Z", "2026-12-14T18:00:00Z");
  assert.equal(stageLine(cooling, at("2026-12-14T18:00:05Z"))?.until, "2026-12-14T18:00:41Z");
});

test("streaming text is cut into blocks at blank lines outside fences only", async () => {
  const { textBlocks } = await import("../src/chat/parts/streaming.ts");
  assert.deepEqual(textBlocks("One.\n\nTwo.\n\n```js\nlet a;\n\nlet b;\n```\n\nThree"), ["One.", "Two.", "```js\nlet a;\n\nlet b;\n```", "Three"]);
  // A list item's indented next paragraph stays with its list.
  assert.deepEqual(textBlocks("- a\n\n  more of a\n- b"), ["- a\n\n  more of a\n- b"]);
  assert.deepEqual(textBlocks(""), []);
});
