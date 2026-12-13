// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentEvent } from "../src/api.ts";
import { commandEntries, commandOutput, readResult } from "../src/chat/parts/commands.ts";
import type { Part, Turn } from "../src/chat/turns.ts";

const call = (id: string, command: string, state: "running" | "done" | "failed", output: string | null): Part => ({
  kind: "tool",
  id,
  name: "run_command",
  arguments: JSON.stringify({ command }),
  state,
  output,
  sources: [],
  startedAt: null,
  ms: null,
});

test("command_output appends to its own call", () => {
  const chunk = (id: string, text: string): AgentEvent => ({ type: "command_output", id, chunk: text });
  let parts: Part[] = [];
  parts = commandOutput(parts, chunk("a", "one\n"));
  parts = commandOutput(parts, chunk("b", "other\n"));
  parts = commandOutput(parts, chunk("a", "two\n"));
  assert.deepEqual(parts, [
    { kind: "command", id: "a", output: "one\ntwo\n" },
    { kind: "command", id: "b", output: "other\n" },
  ]);
  assert.equal(commandOutput(parts, { type: "truncated" }), parts);
});

test("the result's first line says how it ended", () => {
  assert.deepEqual(readResult("exit 0 in 3.2 s\nok\n"), { exit: 0, seconds: 3.2, ended: "exit 0 in 3.2 s", output: "ok\n", failed: false });
  assert.equal(readResult("exit 101 in 1.0 s\n").failed, true);
  assert.deepEqual(readResult("stopped after 120 s (timeout)\nx"), { exit: null, seconds: 120, ended: "stopped after 120 s (timeout)", output: "x", failed: true });
  assert.equal(readResult("stopped by the user\n").ended, "stopped by the user");
  assert.equal(readResult("error: the user said no").ended, "the user said no");
});

test("the pane is rebuilt from stored calls, and the live run streams into it", () => {
  const turns: Turn[] = [
    { role: "assistant", parts: [call("a", "cargo test", "done", "exit 0 in 2.0 s\nall passed\n"), call("w", "x", "done", "{}")], at: null, reply: null },
  ];
  turns[0].parts[1] = { ...turns[0].parts[1], name: "web_search" } as Part;
  const live: Part[] = [call("b", "npm run build", "running", null), { kind: "command", id: "b", output: "building\n" }];
  const entries = commandEntries(turns, live);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], { id: "a", command: "cargo test", state: "done", output: "all passed\n", exit: 0, seconds: 2, ended: "exit 0 in 2.0 s" });
  assert.deepEqual(entries[1], { id: "b", command: "npm run build", state: "running", output: "building\n", exit: null, seconds: null, ended: null });
});
