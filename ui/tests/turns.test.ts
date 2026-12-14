// Run with `node --test ui/tests/` (Node strips the types). Kept outside src so the app's
// typecheck, which has no Node types, does not read it.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Message } from "../src/api.ts";
import { applyEvent, expectedBefore, QUIET_MS, settledMessages, shownRun, statsOf, toTurns, waitFor, type Part } from "../src/chat/turns.ts";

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

test("a page that attached mid-run draws the log up to the run, and the run from its events", () => {
  const log = [question, toolStep, ...results];
  const attached = { user: question.content, parts: [], error: null, stored: true, before: 0 };
  assert.deepEqual(settledMessages(log, attached), []);
  assert.deepEqual(settledMessages(log, { ...attached, before: 1 }), [question]);
  // A run sent from this page, a failed one, or none: the whole log.
  assert.equal(settledMessages(log, { ...attached, before: null }).length, 4);
  assert.equal(settledMessages(log, { ...attached, error: "stopped" }).length, 4);
  assert.equal(settledMessages(log, undefined).length, 4);
});

test("the wait line shows before the first word and while a silent step is written", () => {
  const text: Part = { kind: "text", text: "Writing the app." };
  const tool = (state: "running" | "done"): Part => ({ kind: "tool", id: "t", name: "write_file", arguments: null, state, output: null, sources: [], startedAt: null, ms: null });
  assert.equal(waitFor([], 0), "start");
  assert.equal(waitFor([tool("running")], 60_000), null, "a running tool shows its own state");
  assert.equal(waitFor([tool("done")], 0), "writing");
  assert.equal(waitFor([text], 500), null, "words are streaming");
  assert.equal(waitFor([text], QUIET_MS), "writing", "quiet after words: a tool call is being written");
});

test("a run sent from this page cuts the log once it knows where it began, and an ended one does not", () => {
  const log: Message[] = [question, toolStep, ...results];
  const own = { user: question.content, parts: [], error: null, stored: true, before: 0 };
  assert.deepEqual(settledMessages(log, own), []);
  // A finished run kept for its picture card is drawn from the whole stored turn.
  assert.equal(settledMessages(log, { ...own, before: null }).length, 4);
});

test("a question with no reply after it is marked unanswered, as chat 101's repeats were", () => {
  const ask = (content: string): Message => ({ role: "user", content, created_at: at });
  const answer: Message = { role: "assistant", content: "done", created_at: at };
  // Messages 28 to 31: the same question three times, then an answer to the last.
  const turns = toTurns([ask("pricing card"), ask("pricing card"), ask("pricing card"), answer, ask("stop me")]);
  const marks = turns.flatMap((turn) => (turn.role === "user" ? [Boolean(turn.unanswered)] : []));
  assert.deepEqual(marks, [true, true, false, true]);
});

test("the cut guessed at send: the same words as an unanswered question stand in its place", () => {
  const unanswered: Message[] = [question, toolStep, ...results, { role: "user", content: "again?", created_at: at }];
  assert.equal(expectedBefore(unanswered, "again?"), 4);
  assert.equal(expectedBefore(unanswered, "something else"), 5);
  assert.equal(expectedBefore(unanswered, "again?", true), 5);
  assert.equal(expectedBefore([], "hi"), 0);
});

test("the wait line is gone under a finished drawing", () => {
  const picture = { kind: "image", status: "done" } as unknown as Part;
  assert.equal(waitFor([picture], QUIET_MS + 1, true), null);
  assert.equal(waitFor([picture], QUIET_MS + 1), "writing");
});

test("a call held on his answer waits, then runs, and keeps the server's own time", () => {
  let parts: Part[] = applyEvent([], { type: "tool_started", id: "c1", name: "run_command", arguments: "{}" });
  parts = applyEvent(parts, { type: "permission_asked", id: "p1", tool: "run_command", summary: "Run npm install?", detail: "", choices: ["once", "deny"], warning: null });
  const waiting = parts.find((part) => part.kind === "tool");
  assert.ok(waiting?.kind === "tool" && waiting.waitingSince);
  // Four minutes later he allows it.
  parts = applyEvent(parts, { type: "permission_settled", id: "p1", choice: "once", label: "Allowed once" });
  const running = parts.find((part) => part.kind === "tool");
  assert.ok(running?.kind === "tool" && !running.waitingSince && running.state === "running");
  parts = applyEvent(parts, { type: "tool_finished", id: "c1", ok: true, output: "exit 0 in 3.4 s", ms: 3400 });
  const done = parts.find((part) => part.kind === "tool");
  assert.ok(done?.kind === "tool");
  assert.equal(done.ms, 3400);
  assert.equal(done.state, "done");
});
