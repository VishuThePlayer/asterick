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
