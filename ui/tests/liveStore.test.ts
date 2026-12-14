// Run with `node --test ui/tests/`. The runs in flight, folded once a frame and read by selector.
import assert from "node:assert/strict";
import { test } from "node:test";

import { LiveStore } from "../src/chat/liveStore.ts";
import type { Live } from "../src/chat/runFold.ts";

const run = (token: number): Live => ({ user: "hi", parts: [], error: null, failure: null, drawing: null, stored: false, before: 0, quietSince: "2026-12-14T10:00:00Z", token });
const at = { now: "2026-12-14T10:00:01Z", replaying: false };

test("200 words fold into one commit, and a selector on another chat never fires", () => {
  let frame: (() => void) | null = null;
  const store = new LiveStore((flush) => {
    frame = flush;
    return () => (frame = null);
  });
  store.set(() => ({ 1: run(1), 2: run(7) }));
  let commits = 0;
  let otherChanged = 0;
  let other = store.get()[2];
  store.subscribe(() => {
    commits += 1;
    if (store.get()[2] !== other) {
      otherChanged += 1;
      other = store.get()[2];
    }
  });
  for (let index = 0; index < 200; index += 1) store.push(1, 1, { type: "text_delta", text: "w " }, at);
  assert.equal(commits, 0, "nothing is drawn before the frame");
  (frame as (() => void) | null)?.();
  assert.equal(commits, 1);
  assert.equal(otherChanged, 0);
  const part = store.get()[1]?.parts[0];
  assert.ok(part?.kind === "text" && part.text.length === 400);
});

test("an end folds at once, after the words before it, and a stale token writes nothing", () => {
  const store = new LiveStore(() => () => undefined);
  store.set(() => ({ 1: run(1) }));
  store.push(1, 1, { type: "text_delta", text: "Hello" }, at);
  store.push(1, 1, { type: "error", message: "boom" }, at, true);
  assert.equal(store.get()[1]?.error, "boom");
  assert.ok(store.get()[1]?.parts.length === 1);
  store.push(1, 99, { type: "text_delta", text: "late" }, at, true);
  const part = store.get()[1]?.parts[0];
  assert.ok(part?.kind === "text" && part.text === "Hello");
});
