// Run with `node --test ui/tests/`. Following the thread's end is his intent, not a distance.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FOLLOW_START, follow, springsFor, type FollowEvent, type FollowState } from "../src/kit/arc/follow.ts";

const run = (events: FollowEvent[], state: FollowState = FOLLOW_START) => events.reduce((was, event) => follow(was, event).state, state);

test("a scroll the layout caused, with no input, keeps following", () => {
  const state = run([{ type: "scroll", at: 1000, distance: 600 }]);
  assert.equal(state.following, true);
});

test("a wheel up stops following; coming back to the end himself starts it again", () => {
  const away = run([{ type: "input", at: 1000 }, { type: "scroll", at: 1040, distance: 600 }]);
  assert.equal(away.following, false);
  // A layout scroll later, at the end by chance, does not turn it back on.
  assert.equal(run([{ type: "scroll", at: 5000, distance: 0 }], away).following, false);
  assert.equal(run([{ type: "input", at: 6000 }, { type: "scroll", at: 6050, distance: 10 }], away).following, true);
});

test("a drag of the scrollbar counts as his for as long as it is held", () => {
  const state = run([{ type: "drag", down: true, at: 0 }, { type: "scroll", at: 5000, distance: 400 }]);
  assert.equal(state.following, false);
});

test("a send and the pill start following", () => {
  const away: FollowState = { ...FOLLOW_START, following: false };
  assert.equal(run([{ type: "send" }], away).following, true);
  assert.equal(run([{ type: "pill" }], away).following, true);
});

test("a part that needs him is brought into view while following, else the pill turns amber", () => {
  assert.equal(follow(FOLLOW_START, { type: "attention" }).effect, "reveal");
  assert.equal(follow({ ...FOLLOW_START, following: false }, { type: "attention" }).effect, "needs-you");
});

test("growth over half a viewport is pinned without a spring", () => {
  assert.equal(springsFor(200, 800), true);
  assert.equal(springsFor(500, 800), false);
  assert.equal(springsFor(0, 800), false);
});
