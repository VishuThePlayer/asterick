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

test("a retry stores no new question: the cut is after the whole log, its tool steps kept above", () => {
  // A run that failed after its tool steps: the question and both steps are stored.
  const failed: Message[] = [question, toolStep, ...results];
  assert.equal(expectedBefore(failed, null), 4);
  // A question the server stored and never answered: retried where it stands, not stored again.
  assert.equal(expectedBefore([question], null), 1);
  assert.equal(toTurns(settledMessages(failed, { user: null, parts: [], error: null, stored: true, before: expectedBefore(failed, null) })).filter((turn) => turn.role === "user").length, 1);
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

test("Gemini's sources become one Search slip before the answer's words, live and stored alike", () => {
  const sources = [{ title: "Vite", url: "https://vitejs.dev" }];
  const answer: Message = { role: "assistant", content: "Vite is fast.", created_at: at, reply: { model: "comma:gemini-web:Neon", tools: true, seconds: 4, sources } };
  const stored = toTurns([question, answer])[1];
  assert.ok(stored?.role === "assistant");
  assert.deepEqual(stored.parts.map((part) => part.kind), ["sources", "text"]);
  let live: Part[] = applyEvent([], { type: "text_delta", text: "Vite is fast." });
  live = applyEvent(live, { type: "sources", sources });
  live = applyEvent(live, { type: "sources", sources });
  assert.deepEqual(live.map((part) => part.kind), ["sources", "text"]);
});

test("a four-file turn groups its calls live exactly as it does once stored", async () => {
  const { blocksOf } = await import("../src/chat/blocks.ts");
  const ids = ["w1", "w2", "w3", "w4"];
  let live: Part[] = [];
  for (const id of ids) {
    live = applyEvent(live, { type: "tool_started", id, name: "write_file", arguments: JSON.stringify({ path: `${id}.js`, content: "x" }) });
    live = applyEvent(live, { type: "permission_settled", id: `p-${id}`, choice: "once", label: "Edited automatically" });
    live = applyEvent(live, { type: "tool_finished", id, ok: true, output: `created ${id}.js: +1 -0` });
  }
  const step: Message = { role: "assistant", content: "", tool_calls: ids.map((id) => ({ id, name: "write_file", arguments: JSON.stringify({ path: `${id}.js`, content: "x" }) })), created_at: at };
  const stored = toTurns([question, step, ...ids.map((id): Message => ({ role: "tool", tool_call_id: id, content: `created ${id}.js: +1 -0` }))])[1];
  assert.ok(stored?.role === "assistant");
  const shape = (parts: Part[]) => blocksOf(parts).map((block) => (block.kind === "tools" ? `tools:${block.tools.length}` : block.kind));
  assert.deepEqual(shape(live), ["tools:4"]);
  assert.deepEqual(shape(live), shape(stored.parts));
  // Live, each call keeps how it was settled as its caption.
  const [group] = blocksOf(live);
  assert.ok(group?.kind === "tools" && group.tools.every((tool) => tool.permit?.label === "Edited automatically"));
});

test("a command's output does not split its calls: the blocks are the same live and stored", async () => {
  const { blocksOf } = await import("../src/chat/blocks.ts");
  const run = JSON.stringify({ command: "npm test" });
  const write = JSON.stringify({ path: "a.js", content: "x" });
  let live: Part[] = [];
  live = applyEvent(live, { type: "tool_started", id: "c1", name: "run_command", arguments: run });
  live = applyEvent(live, { type: "command_output", id: "c1", chunk: "ok\n" });
  live = applyEvent(live, { type: "tool_finished", id: "c1", ok: true, output: "exit 0 in 1.0 s\nok" });
  live = applyEvent(live, { type: "tool_started", id: "w1", name: "write_file", arguments: write });
  live = applyEvent(live, { type: "tool_finished", id: "w1", ok: true, output: "created a.js: +1 -0" });
  assert.ok(live.some((part) => part.kind === "command"));
  const step: Message = { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "run_command", arguments: run }, { id: "w1", name: "write_file", arguments: write }], created_at: at };
  const stored = toTurns([question, step, { role: "tool", tool_call_id: "c1", content: "exit 0 in 1.0 s\nok" }, { role: "tool", tool_call_id: "w1", content: "created a.js: +1 -0" }])[1];
  assert.ok(stored?.role === "assistant");
  const shape = (parts: Part[]) => blocksOf(parts).map((block) => (block.kind === "tools" ? `tools:${block.tools.map((tool) => tool.id).join(",")}` : block.kind));
  assert.deepEqual(shape(live), ["tools:c1,w1"]);
  assert.deepEqual(shape(live), shape(stored.parts));
});

test("calls are drawn flat while their turn is open; only a turn already old folds them under a head", async () => {
  const { groupMode } = await import("../src/chat/blocks.ts");
  for (const count of [1, 2, 4, 12]) assert.equal(groupMode(count, true), "flat");
  assert.equal(groupMode(1, false), "flat");
  assert.equal(groupMode(2, false), "collapsed");
  assert.equal(groupMode(4, false), "collapsed");
});

test("an answer asked again is kept as version 1 behind the newer one, and the question is answered", () => {
  const first: Message = { role: "assistant", content: "Version one.", tool_calls: [], created_at: at, superseded: true };
  const second: Message = { role: "assistant", content: "Version two.", tool_calls: [], created_at: at };
  const turns = toTurns([question, first, second]);
  assert.equal(turns.length, 2);
  const [asked, reply] = turns;
  assert.ok(asked?.role === "user" && !asked.unanswered);
  assert.ok(reply?.role === "assistant");
  assert.deepEqual(reply.parts, [{ kind: "text", text: "Version two." }]);
  assert.deepEqual(reply.versions?.map((version) => version.parts), [[{ kind: "text", text: "Version one." }]]);
});
