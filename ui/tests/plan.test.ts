// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Message } from "../src/api.ts";
import { approval, openPlan, planText, readPlan } from "../src/chat/parts/plan.ts";
import { toTurns } from "../src/chat/turns.ts";

const plan = JSON.stringify({ title: "Dark mode", steps: ["add a toggle", "store it"], files: ["ui/x.tsx"] });
const asked: Message = { role: "user", content: "add dark mode" };
const proposed: Message = { role: "assistant", content: "", tool_calls: [{ id: "p1", name: "propose_plan", arguments: plan }] };
const result: Message = { role: "tool", tool_call_id: "p1", content: "The plan is with the user. Stop here." };

test("a stored plan becomes a plan part that waits on him until he says something", () => {
  const turns = toTurns([asked, proposed, result]);
  const last = turns.at(-1);
  assert.equal(last?.role, "assistant");
  assert.deepEqual(
    last?.role === "assistant" && last.parts.find((part) => part.kind === "plan"),
    { kind: "plan", id: "p1", arguments: plan },
  );
  assert.equal(openPlan(turns), "p1");
  assert.equal(openPlan(toTurns([asked, proposed, result, { role: "user", content: "Go ahead with the plan." }])), null);
});

test("a refused plan call draws no card", () => {
  const refused: Message = { role: "tool", tool_call_id: "p1", content: "error: this chat is in Plan mode" };
  const turns = toTurns([asked, proposed, refused]);
  assert.equal(openPlan(turns), null);
});

test("the plan reads as numbered steps and Approve says which plan", () => {
  const read = readPlan(plan);
  assert.deepEqual(read, { title: "Dark mode", steps: ["add a toggle", "store it"], files: ["ui/x.tsx"], commands: [] });
  assert.equal(read && planText(read), "1. add a toggle\n2. store it");
  assert.equal(readPlan("{bad"), null);
  assert.equal(approval(null), "Go ahead with the plan.");
  assert.equal(approval("1. only this"), "Go ahead with this plan:\n1. only this");
});
