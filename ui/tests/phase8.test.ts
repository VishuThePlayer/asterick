// Run with `node --test ui/tests/`. The small truths: one row per model name, the Undo key, the toast clock.
import assert from "node:assert/strict";
import { test } from "node:test";

import { dedupeModels, levelFor, modelName, readLast, writeLast } from "../src/modelNames.ts";
import { isUndoKey, resumeWith } from "../src/kit/arc/toastKeys.ts";

test("the picker has one row per name; Relay's routes to Gemini web are folded apart", () => {
  const rows = [{ id: "comma:gemini-web:Neon" }, { id: "relay:gemini-web:Neon" }, { id: "relay:claude:sonnet" }, { id: "comma:gemini-web:Hydrogen" }, { id: "relay:gemini-web:Hydrogen" }];
  const { main, relay } = dedupeModels(rows);
  assert.deepEqual(main.map((row) => row.id), ["comma:gemini-web:Neon", "relay:claude:sonnet", "comma:gemini-web:Hydrogen"]);
  assert.deepEqual(relay.map((row) => row.id), ["relay:gemini-web:Neon", "relay:gemini-web:Hydrogen"]);
});

test("AI Studio's rows are named for people and kept beside the Gemini API's of the same name", () => {
  assert.equal(modelName("comma:aistudio:gemini-4-neon"), "Gemini 4 Neon");
  assert.equal(modelName("comma:aistudio:gemini-4-hydrogen"), "Gemini 4 Hydrogen");
  assert.equal(modelName("comma:aistudio:gemini-pro-latest"), "Gemini Pro (latest)");
  assert.equal(modelName("comma:aistudio:gemini-3.8-flash"), "Gemini 3.8 Flash");
  assert.equal(modelName("comma:aistudio:gemini-3.5-flash-lite"), "Gemini 3.5 Flash-Lite");
  const rows = [
    { id: "gemini:gemini-3.5-flash-lite", group: "Gemini API" },
    { id: "comma:aistudio:gemini-3.5-flash-lite", group: "AI Studio (beta)" },
    { id: "comma:gemini-web:Neon", group: "Gemini web" },
  ];
  assert.deepEqual(dedupeModels(rows).main.map((row) => row.id), rows.map((row) => row.id));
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

test("Ctrl+Z with a button focused (a field with no text) is the toast's Undo", () => {
  assert.equal(isUndoKey({ key: "z", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, { field: true, hasText: false }), true);
});

test("a restore that fails says so with Try again, and Try again restores", async () => {
  const { undoOrSay } = await import("../src/kit/arc/toastKeys.ts");
  const shown: { message: string; tone?: string; action?: { label: string; onClick: () => void; shortcut?: string } }[] = [];
  let tries = 0;
  const restore = async () => {
    tries += 1;
    if (tries === 1) throw new Error("server down");
  };
  assert.equal(await undoOrSay(restore, (toast) => shown.push(toast), "restore the chat"), false);
  assert.equal(shown.length, 1);
  assert.ok(shown[0]?.message.startsWith("Could not restore the chat"));
  assert.equal(shown[0]?.tone, "error");
  assert.deepEqual([shown[0]?.action?.label, shown[0]?.action?.shortcut], ["Try again", "undo"]);
  shown[0]?.action?.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(tries, 2);
  assert.equal(shown.length, 1);
  assert.equal(await undoOrSay(async () => undefined, (toast) => shown.push(toast), "restore the chat"), true);
});
