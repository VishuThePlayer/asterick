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
