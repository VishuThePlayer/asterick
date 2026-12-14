// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { noFolder, toolsHint } from "../src/chat/parts/notices.ts";
import { applyEvent } from "../src/chat/turns.ts";

test("Neon on High says it answers without tools and offers Low", () => {
  assert.deepEqual(toolsHint("relay:gemini-web:Neon", "Neon", "high", ["off", "low", "high"]), {
    text: "Neon on High answers without tools.",
    action: "Switch to Low for tools",
    to: "low",
  });
  assert.equal(toolsHint("relay:gemini-web:Neon", "Neon", "low", ["low", "high"]), null);
  assert.equal(toolsHint("relay:claude:sonnet", "Sonnet", "high", ["low", "high"]), null);
  assert.equal(toolsHint("auto", "Auto", "high", []), null);
});

test("Pick a folder is offered once per reply", () => {
  let parts = applyEvent([], { type: "text_delta", text: "Pick a folder first." });
  parts = applyEvent(parts, { type: "no_folder" });
  parts = noFolder(parts, { type: "no_folder" });
  assert.deepEqual(parts.map((part) => part.kind), ["text", "no_folder"]);
  assert.equal(noFolder(parts, { type: "truncated" }), parts);
});

test("a Gemini API stand-in is said in the footer", async () => {
  const { servedText } = await import("../src/chat/parts/notices.ts");
  const name = (id: string) => (id === "relay:gemini-web:Neon" ? "Neon" : id);
  assert.equal(servedText("relay:gemini-web:Neon > gemini-api:gemini-3.1-flash-lite (gemini-web failed: timeout)", true, name), "answered by Gemini API: Neon was too slow");
  assert.equal(servedText("relay:gemini-web:Neon > gemini-api:x (gemini-web paused)", true, name), "answered by Gemini API: Neon was waiting for a CAPTCHA");
  assert.equal(servedText("relay:gemini-web:Neon", false, name), "Neon, without tools");
  assert.equal(servedText("relay:gemini-web:Neon", true, name), "Neon");
});

test("the Pick a folder card is kept on the saved reply, and is done once a folder that exists is set", async () => {
  const { toTurns } = await import("../src/chat/turns.ts");
  const { folderCardState } = await import("../src/chat/parts/notices.ts");
  const reply = { model: "relay:gemini-web:Neon", tools: false, seconds: 3, tokens_per_second: null, truncated: false, notes: [{ code: "no_folder", text: "No working folder is set." }, { code: "claims_warning", text: "Nothing was changed on your PC; this model didn't use tools." }] };
  const turns = toTurns([
    { role: "user", content: "create notes.txt with a todo list" },
    { role: "assistant", content: "Pick a folder first.", reply },
  ] as never);
  const last = turns.at(-1);
  assert.ok(last && last.role === "assistant");
  assert.deepEqual(last.parts.map((part) => part.kind), ["text", "no_folder", "note"]);
  const card = last.parts[1] as { kind: "no_folder"; missing?: string };
  assert.equal(folderCardState(card, { workdir: null }).done, false);
  assert.deepEqual(folderCardState(card, { workdir: "C:\\coding\\neon-live", exists: true }), { text: "Working folder: C:\\coding\\neon-live", done: true });
});

test("a deleted working folder is named on the card, and the card is not done while it is still the pick", async () => {
  const { toTurns } = await import("../src/chat/turns.ts");
  const { folderCardState } = await import("../src/chat/parts/notices.ts");
  const gone = "The working folder C:\\coding\\gone no longer exists. Pick another.";
  const streamed = applyEvent([], { type: "no_folder", missing: gone });
  assert.deepEqual(streamed, [{ kind: "no_folder", missing: gone }]);
  const reply = { model: "relay:claude:sonnet", tools: true, seconds: 3, tokens_per_second: null, truncated: false, notes: [{ code: "workdir_missing", text: gone }] };
  const turns = toTurns([{ role: "user", content: "list the folder" }, { role: "assistant", content: "It is gone.", reply }] as never);
  const card = (turns.at(-1) as { parts: { kind: string; missing?: string }[] }).parts[1]!;
  assert.deepEqual(card, { kind: "no_folder", missing: gone });
  assert.deepEqual(folderCardState(card, { workdir: "C:\\coding\\gone", exists: false }), { text: gone, done: false });
  assert.equal(folderCardState(card, { workdir: "C:\\coding\\other", exists: true }).done, true);
});

test("the Image chip picked on a new chat makes the first message a drawing, once", async () => {
  const { firstSend, setComposerExtras, composerExtras } = await import("../src/chat/composerState.ts");
  assert.deepEqual(firstSend("hello"), { ask: "hello" });
  setComposerExtras(null, { image: true, aspect: "16:9" });
  assert.deepEqual(firstSend("a minimal flat rocket"), { draw: { prompt: "a minimal flat rocket", aspect: "16:9" } });
  assert.equal(composerExtras(null).image, false);
  assert.deepEqual(firstSend("next"), { ask: "next" });
});
