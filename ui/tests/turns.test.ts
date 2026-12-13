// Run with `node --test ui/tests/` (Node strips the types). Kept outside src so the app's
// typecheck, which has no Node types, does not read it.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Message } from "../src/api.ts";
import { shownRun, statsOf, toTurns, type Part } from "../src/chat/turns.ts";

const at = "2026-12-13T10:00:00Z";
const question: Message = { role: "user", content: "what is new?", created_at: at };
const toolStep: Message = {
  role: "assistant",
  content: "",
  tool_calls: [
    { id: "a", name: "web_search", arguments: "{}" },
    { id: "b", name: "web_search", arguments: "{}" },
  ],
  created_at: at,
};
const results: Message[] = [
  { role: "tool", tool_call_id: "a", content: "one" },
  { role: "tool", tool_call_id: "b", content: "two" },
];
const tools = (parts: Part[]) => parts.filter((part) => part.kind === "tool").length;

test("a run that failed after its tool steps shows the question once", () => {
  // The server stored the question and both tool steps before the next step failed.
  const turns = toTurns([question, toolStep, ...results]);
  const reply = turns[1];
  assert.equal(turns.filter((turn) => turn.role === "user").length, 1);
  assert.ok(reply?.role === "assistant" && tools(reply.parts) === 2);

  // The live run watched the same steps; only its error is left to draw.
  const liveParts = reply.role === "assistant" ? reply.parts : [];
  const failed = { user: question.content, parts: liveParts, error: "no key is ready", stored: true };
  assert.deepEqual(shownRun(failed), { user: null, parts: [] });

  // A message no model took is not stored, so the run keeps it on screen.
  const refused = { user: question.content, parts: [], error: "no model", stored: false };
  assert.deepEqual(shownRun(refused), { user: question.content, parts: [] });
});

test("the stored model footer comes back after a reload", () => {
  const answer: Message = {
    role: "assistant",
    content: "Here it is.",
    tool_calls: [],
    created_at: at,
    reply: { model: "relay:claude:sonnet", tools: true, seconds: 3 },
  };
  const turns = toTurns([question, toolStep, ...results, answer]);
  const reply = turns[1];
  assert.equal(turns.length, 2, "the steps of one reply are one turn");
  assert.ok(reply?.role === "assistant");
  assert.deepEqual(statsOf(reply.reply), {
    tokensPerSecond: null,
    seconds: 3,
    served: { model: "relay:claude:sonnet", tools: true },
  });
  // Replies stored before the footer was kept have none.
  const old = toTurns([question, { ...answer, reply: undefined }])[1];
  assert.ok(old?.role === "assistant" && statsOf(old.reply) === undefined);
});
