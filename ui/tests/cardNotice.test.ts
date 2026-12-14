// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { quietWords, writerDownWords } from "../src/x/cardNotice.ts";

const at = (iso: string) => iso.slice(11, 16);

test("the card names the real blocker, and when it lifts", () => {
  assert.equal(writerDownWords({ why: "Relay is down", until: null }, at), "Relay is down");
  assert.equal(
    writerDownWords({ why: "All reply models are out of quota", until: "2026-12-15T08:00:00Z" }, at),
    "All reply models are out of quota until 08:00",
  );
  assert.equal(
    writerDownWords({ why: "No reply model can answer: Relay is down; gemini:gemini-3.5-flash has no API key; glm is switched off" }, at),
    "No reply model can answer: Relay is down; Gemini 3.5 Flash has no API key; glm is switched off",
  );
});

test("quiet hours are said with the hour they end, and not otherwise", () => {
  assert.equal(quietWords({ until: "09:30" }), "Quiet hours until 09:30: drafts wait");
  assert.equal(quietWords(null), null);
  assert.equal(quietWords(undefined), null);
});
