// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { AUTO_ANY_ASK, AUTO_ANY_NOTE, autoAskWords, fallbackWords } from "../src/x/cardNotice.ts";

test("the Auto question for replies follows the any-reply switch", () => {
  assert.match(autoAskWords("replies", false), /only under accounts and searches flagged Auto/);
  assert.doesNotMatch(autoAskWords("replies", true), /only under accounts/);
  assert.match(autoAskWords("replies", true), /under any post that passes every check/);
  assert.match(autoAskWords("posts", true), /project posts/);
});

test("turning the any-reply switch on says the Auto column stops mattering", () => {
  assert.match(AUTO_ANY_ASK, /not only under accounts and searches flagged Auto/);
  assert.match(AUTO_ANY_NOTE, /no effect/);
});

test("the fall-back line names the time, and is absent before he has opened X Manager", () => {
  assert.equal(fallbackWords(null), null);
  assert.equal(fallbackWords(undefined), null);
  assert.equal(fallbackWords("2026-12-16T08:00:00Z", () => "Wed 13:30"), "Falls back to Draft on Wed 13:30 unless you open X Manager before then");
});
