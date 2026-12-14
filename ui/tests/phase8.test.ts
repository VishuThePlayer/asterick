// Run with `node --test ui/tests/`. The small truths: one row per model name, the Undo key, the toast clock.
import assert from "node:assert/strict";
import { test } from "node:test";

import { dedupeModels, levelFor, readLast, writeLast } from "../src/modelNames.ts";
import { isUndoKey, resumeWith } from "../src/kit/arc/toastKeys.ts";

test("the picker has one row per name; Relay's routes to Gemini web are folded apart", () => {
  const rows = [{ id: "comma:gemini-web:Neon" }, { id: "relay:gemini-web:Neon" }, { id: "relay:claude:sonnet" }, { id: "comma:gemini-web:Hydrogen" }, { id: "relay:gemini-web:Hydrogen" }];
  const { main, relay } = dedupeModels(rows);
  assert.deepEqual(main.map((row) => row.id), ["comma:gemini-web:Neon", "relay:claude:sonnet", "comma:gemini-web:Hydrogen"]);
  assert.deepEqual(relay.map((row) => row.id), ["relay:gemini-web:Neon", "relay:gemini-web:Hydrogen"]);
});

test("a new chat remembers the last model, and each model the level he last picked", () => {
  const box = new Map<string, string>();
  const storage = { getItem: (key: string) => box.get(key) ?? null, setItem: (key: string, value: string) => void box.set(key, value) };
  assert.equal(readLast(storage), null);
  writeLast({ model: "comma:gemini-web:Neon", thinking: "high" }, storage);
  assert.deepEqual(readLast(storage), { model: "comma:gemini-web:Neon", thinking: "high", levels: { "comma:gemini-web:Neon": "high" } });
  assert.equal(levelFor("comma:gemini-web:Neon", readLast(storage)), "high");
  assert.equal(levelFor("comma:gemini-web:Hydrogen", readLast(storage)), "low");
  assert.equal(levelFor("relay:claude:sonnet", readLast(storage)), null);
});

test("Ctrl+Z is Undo unless a field with text has focus; Z alone only with nothing focused", () => {
  const key = (over: Partial<Parameters<typeof isUndoKey>[0]>) => ({ key: "z", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
  assert.equal(isUndoKey(key({ ctrlKey: true }), { field: false, hasText: false }), true);
  assert.equal(isUndoKey(key({ ctrlKey: true }), { field: true, hasText: true }), false);
  assert.equal(isUndoKey(key({ metaKey: true }), { field: true, hasText: false }), true);
  assert.equal(isUndoKey(key({}), { field: false, hasText: false }), true);
  assert.equal(isUndoKey(key({}), { field: true, hasText: false }), false);
  assert.equal(isUndoKey(key({ ctrlKey: true, shiftKey: true }), { field: false, hasText: false }), false);
});

test("a toast that waited while the window was away has 4 s at least when he is back", () => {
  assert.equal(resumeWith(500), 4_000);
  assert.equal(resumeWith(7_000), 7_000);
});
