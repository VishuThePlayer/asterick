// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { RouteStep, RouteStepState } from "../src/api.ts";
import { changes, diff, dirty, reduce, routeOf, stale, start, type Draft } from "../src/routing/draft.ts";
import { diffSentence, heldWords, markOf, scoreText, whyLine } from "../src/routing/words.ts";

const FLASH = "gemini:gemini-3.5-flash";
const LITE = "gemini:gemini-3.1-flash-lite";
const SONNET = "relay:claude:sonnet";

const fresh = (): Draft => start(4, { reply: [SONNET, FLASH, LITE], check: [FLASH, SONNET] });

test("a move changes the draft; a move to the same place changes nothing and is not dirty", () => {
  const draft = fresh();
  assert.equal(reduce(draft, { type: "move", job: "reply", from: 1, to: 1 }), draft);
  const down = reduce(draft, { type: "move", job: "reply", from: 0, to: 2 });
  assert.deepEqual(routeOf(down, "reply"), [FLASH, LITE, SONNET]);
  assert.ok(dirty(down, "reply"));
  const back = reduce(down, { type: "move", job: "reply", from: 2, to: 0 });
  assert.ok(!dirty(back, "reply"), "moved back is no edit");
  const up = reduce(draft, { type: "move", job: "reply", from: 2, to: 0 });
  assert.deepEqual(routeOf(up, "reply"), [LITE, SONNET, FLASH]);
});

test("add goes at the end or at an index, and adding a step already there does nothing", () => {
  const draft = fresh();
  assert.deepEqual(routeOf(reduce(draft, { type: "add", job: "check", step: LITE }), "check"), [FLASH, SONNET, LITE]);
  assert.deepEqual(routeOf(reduce(draft, { type: "add", job: "check", step: LITE, at: 0 }), "check"), [LITE, FLASH, SONNET]);
  assert.equal(reduce(draft, { type: "add", job: "check", step: FLASH }), draft);
});

test("removing the last step leaves an empty draft that changes still reports", () => {
  let draft = reduce(fresh(), { type: "remove", job: "check", step: FLASH });
  assert.deepEqual(routeOf(draft, "check"), [SONNET]);
  draft = reduce(draft, { type: "remove", job: "check", step: SONNET });
  assert.deepEqual(changes(draft), { check: [] });
  assert.deepEqual(routeOf(reduce(draft, { type: "discard", job: "check" }), "check"), [FLASH, SONNET]);
});

test("diff counts moved, added and removed", () => {
  assert.deepEqual(diff([SONNET, FLASH, LITE], [FLASH, SONNET, LITE]), { moved: 2, added: [], removed: [] });
  assert.deepEqual(diff([SONNET, FLASH], [FLASH, "glm"]), { moved: 0, added: ["glm"], removed: [SONNET] });
  assert.equal(diffSentence(diff([SONNET, FLASH, LITE], [FLASH, SONNET])), "2 moved, 1 removed");
  assert.equal(diffSentence(diff([FLASH], [FLASH])), "");
});

test("changes lists only the jobs with an edit", () => {
  const draft = reduce(fresh(), { type: "move", job: "reply", from: 0, to: 1 });
  assert.deepEqual(Object.keys(changes(draft)), ["reply"]);
});

test("synced with no edit takes the server's routes; with an edit it keeps it and the draft is stale", () => {
  const server = { reply: [FLASH, SONNET], check: [FLASH, SONNET] };
  const clean = reduce(fresh(), { type: "synced", revision: 5, server });
  assert.equal(clean.base, 5);
  assert.deepEqual(routeOf(clean, "reply"), [FLASH, SONNET]);
  assert.ok(!stale(clean, 5));
  const edited = reduce(fresh(), { type: "move", job: "check", from: 0, to: 1 });
  const kept = reduce(edited, { type: "synced", revision: 5, server });
  assert.deepEqual(routeOf(kept, "check"), [SONNET, FLASH]);
  assert.ok(stale(kept, 5));
  const rebased = reduce(kept, { type: "rebase" });
  assert.ok(!stale(rebased, 5));
  assert.deepEqual(routeOf(rebased, "check"), [SONNET, FLASH]);
});

test("a preset touches only its jobs", () => {
  const draft = reduce(fresh(), { type: "preset", changes: { reply: [FLASH, LITE, SONNET] } });
  assert.ok(dirty(draft, "reply"));
  assert.ok(!dirty(draft, "check"));
});

const step = (state: RouteStepState, extra: Partial<RouteStep> = {}): RouteStep => ({
  step: FLASH,
  state,
  quota: null,
  last_ok: null,
  last_error: null,
  calls_24h: 0,
  failures_24h: 0,
  latency_ms: null,
  dry_days: 0,
  skipped: null,
  score: null,
  ...extra,
});

test("each state has its why line, and the normal state prints little", () => {
  const now = Date.parse("2026-12-14T10:00:00Z");
  const soon = new Date(now + 40_000).toISOString();
  const later = new Date(now + 3 * 3_600_000).toISOString();
  const states: [RouteStepState, RegExp][] = [
    [{ kind: "no_key" }, /^no key set$/],
    [{ kind: "key_refused" }, /refused the key/],
    [{ kind: "cooling", until: soon }, /^cooling down, 40 s$/],
    [{ kind: "capped", window: "day", resets_at: later }, /^day cap reached, back at /],
    [{ kind: "capped", window: "hour", resets_at: null }, /^hour cap reached$/],
    [{ kind: "quota_out", resets_at: later }, /^used up for today, back at /],
    [{ kind: "down", why: "Relay is not running" }, /^Relay is not running$/],
    [{ kind: "off" }, /^local model is off$/],
  ];
  for (const [state, words] of states) {
    assert.match(heldWords(state, now), words, state.kind);
    assert.equal(markOf(step(state), true, now), "slashed", state.kind);
  }
  assert.equal(heldWords({ kind: "ready" }), "");
  assert.equal(whyLine(step({ kind: "ready" }), false, now), "ready, not called today");
  const answered = step({ kind: "ready" }, { last_ok: new Date(now - 60_000).toISOString(), latency_ms: 410 });
  assert.equal(whyLine(answered, false, now), "ready · 410 ms");
  assert.equal(whyLine(answered, true, now), "taking the work · 410 ms");
  assert.equal(markOf(answered, true, now), "filled");
  assert.equal(markOf(answered, false, now), "ring");
  assert.equal(markOf(step({ kind: "ready" }), true, now), "ring", "not proven lately");
  assert.equal(whyLine(step({ kind: "paced" }), true, now), "taking the work · paced by Comma");
});

test("an unmeasured model says so, and a measured one shows its number", () => {
  assert.equal(scoreText(null), "unmeasured");
  const score = (value: number) => ({ value, kind: "reply", measured_on: "2026-12-13", drafts: 3, source: "bake-off" });
  assert.equal(scoreText(score(6)), "6.0");
  assert.equal(scoreText(score(5.92)), "5.92");
  assert.equal(scoreText(score(6.15)), "6.15");
});

test("Gemini web on the routing page says whether it is direct or through Relay", async () => {
  const { routeStepName, isRelayFallback, modelName } = await import("../src/modelNames.ts");
  assert.equal(routeStepName("comma:gemini-web:Neon"), "Neon, Gemini web (direct)");
  assert.equal(routeStepName("relay:gemini-web:Neon"), "Neon, Gemini web (via Relay)");
  assert.equal(routeStepName("relay:claude:sonnet"), "Claude Sonnet");
  assert.ok(isRelayFallback("relay:gemini-web") && !isRelayFallback("comma:gemini-web:Neon"));
  assert.equal(modelName("comma:gemini-web:Neon"), "Neon");
});
