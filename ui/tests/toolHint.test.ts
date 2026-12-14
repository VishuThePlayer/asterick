// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { hintFrom, titleOf } from "../src/chat/toolHint.ts";

const label = { running: "Writing a file", done: "Wrote a file" };

test("the hint is the path, not the file content sent before it", () => {
  const args = JSON.stringify({ content: '{ "name": "habit-tracker" }\n', path: "habit-tracker/package.json" });
  assert.equal(hintFrom(args), "habit-tracker/package.json");
});

test("meaningful keys win in order, then the first short string; payloads never show", () => {
  assert.equal(hintFrom(JSON.stringify({ name: "x", query: "rust sse" })), "rust sse");
  assert.equal(hintFrom(JSON.stringify({ old: "a", new: "b", reason: "tidy" })), "tidy");
  assert.equal(hintFrom(JSON.stringify({ content: "all of it", old: "a", new: "b" })), null);
  assert.equal(hintFrom(JSON.stringify({ body: "x".repeat(500), story_id: 12 })), "story 12");
  assert.equal(hintFrom("not json"), null);
});

test("a hint is one clipped line, and a long path keeps its end", () => {
  assert.equal(hintFrom(JSON.stringify({ command: "npm install\nnpm run build" })), "npm install …");
  const path = `C:/coding/${"deep/".repeat(30)}App.tsx`;
  const hint = hintFrom(JSON.stringify({ path })) ?? "";
  assert.equal(hint.length, 80);
  assert.ok(hint.startsWith("…") && hint.endsWith("/App.tsx"));
});

test("a write or edit row says the path itself", () => {
  const args = JSON.stringify({ content: "export default 1", path: "src/App.tsx" });
  assert.deepEqual(titleOf({ name: "write_file", arguments: args, state: "done" }, label), { name: "Wrote src/App.tsx", hint: null });
  assert.deepEqual(titleOf({ name: "edit_file", arguments: JSON.stringify({ file_path: "a.rs", old: "x", new: "y" }), state: "running" }, label), { name: "Editing a.rs", hint: null });
  // Without a path it falls back to the label, and other tools keep their label and hint.
  assert.deepEqual(titleOf({ name: "write_file", arguments: "{}", state: "done" }, label), { name: "Wrote a file", hint: null });
  assert.deepEqual(titleOf({ name: "web_search", arguments: JSON.stringify({ query: "glm" }), state: "done" }, { running: "Searching", done: "Searched" }), { name: "Searched", hint: "glm" });
});
