# Reply pipeline v2 (2026-12-12)

From `autopilot_log` (25 rows), `work_steps` (37, recorded only from 07:28 UTC), `provider_calls`, `reply_candidates` and `posts`, read at 08:11 UTC. Round and timing figures rest on three traces; views are the latest snapshot, not settled.

## 1. What went wrong today

**Outcome.** 24 autopilot decisions: 9 sent (all @Kalshi), 15 skipped. Supply was 32 fresh posts from 11 accounts in 7 hours (4.6 an hour): 13 Kalshi text posts, 13 with a picture or video, 6 other text posts. 12 an hour is out of reach until reading finds about three times more posts; the checks are not the cap.

| Skip reason | n | Verdict |
|---|---|---|
| `understood` (vision out of quota) | 10 | Not a judgment of the post. Fixed by the new models and retry. |
| `one_per_author` | 3 | Wrong, already removed. One was a 37K-view Kalshi post, 2 minutes old. |
| `reader_sense` | 1 | Real catch: the writer put the quoted post's token counts under a post about another model. |
| fact check (`options`) | 1 | False positive, three rounds. |

**Checks.**
- Fact check: dropped 13 of 15 options in the five recorded writer rounds. 11 were opinions, questions or first-person lines; it rewrote questions into statements ("will the slip give rivals…" became "The slip gives rivals…"). One real catch (an invented millennial figure), one borderline (an invented "junior dev friends" story). The same @ramxcodes post passed 3 of 3 five minutes later: it is noise.
- "A different model" was not true: in both recorded sent traces the writer, fact check and second reader were all Groq gpt-oss-120b, because Gemini lite had no key ready.
- `not_sensitive`: one false positive ("for God's sake"), two misses that were sent (JD Vance on the NHS, the US on China's arsenal). The second reader also answered "not sensitive" on both.
- `adds_something` cannot fail on the writer's own label, and its 5-word floor would block his "Wadu heck" (204 views).
- `clean` let U+202F, U+2011 and long dashes through in 4 of 9 sent replies.
- `varied_opener`, `not_a_copy`, `one_per_thread`, `in_time`: no failures.
- The second reader sees only `@handle: text`, never the picture description or quote.

**Rounds.** Two sent in round 1; one failed all three. Rounds give the writer no feedback, so it wrote the same three options three times, and each round repeated the search (three junk result sets in 14 seconds) and would repeat the thread read.

**Time and calls.** 3 model calls per sent reply, 1.2 to 1.5 s in total. Wall time was 15 s and 103 s; the thread read took 7 s and 94 s. Lag from post to reply: 12 to 59 minutes, median 27, with 5 to 25 replies already there.

**What was sent.** Six formal questions ("how will journals adjust their verification pipelines?") and three `add` lines with numbers from search snippets nobody stored, so they cannot be audited. 14 to 23 words, all lowercase, against his rule "replies start with a capital (19 of 23)". Views: 1, 6, 30, 65, 101, 109, 109, 191. The 12-minute reply got 191, the 59-minute one 6. That beats his median reply (17) but nothing like his best: "That's crazy thing to witness" (12,180, under a video), "What is this guy doing 😭" (257). The prompt forbids that shape. `voice_profiles` has no live row, and the autopilot's own replies already rank among "his" top replies.

## 2. Target pipeline

| Step | What | Model route | Calls |
|---|---|---|---|
| Pick | Score, not most-viewed | none | 0 |
| Read | Thread, pictures, quote, once per post | vision route | 0 to 3, cached |
| Search | Only when the post names something | bridge | 0 or 1 |
| Write | 4 options | reply route | 1 |
| Judge | Claims, fit and noise in one call | check route, never the writer's model | 1 |
| Round 2 | Only with feedback | same | 2 |
| Send | Freshest first | none | 0 |

Typical 2 model calls (was 3), worst 4 plus vision (was 9, plus three searches and thread reads).

- **Pick.** `score = ln(1 + views / max(age_min, 2)) - 0.5 * ln(1 + replies) - 1.0 * sent_to_author_last_hour`. No per-author limit: the penalty only loses to another eligible post. `max_age_minutes = 30`. A queued reply is dropped once its post passes 30 minutes, and the freshest goes first, not the most viewed.
- **Read.** Build one `Context` (thread, `Seen`, search results) and reuse it in every round. Store search snippets in the Read step's lines. A first-frame video stays eligible for `reaction` only; a fully blind post waits for the vision retry.
- **Search.** Keep the builder's `entities()`. Also drop "BREAKING" and "JUST IN" from the query, and never search for a post with no names.
- **Write.** Four options in one call: two `reaction`, one `take`, one `question`; `add` replaces `take` only when a relevant search result exists. Drop `experience`: it produced the one invented story. Examples are his top eight replies by views, excluding rows with `autopilot_log.actor = 'autopilot'`. Pass the last 20 openers in as "do not begin with". Gemini lite first, Groq second.
- **Judge.** Merge the fact check and second reader. The judge sees the full SOURCE and all options; code sends the first passing option, `reaction` first. Sensitivity is the judge's `post_sensitive` plus a regex cut to unambiguous terms.
- **Code checks that stay.** `in_time`, `target`, `one_per_thread`, `clean` (plus typography), `not_a_copy`, `varied_opener`, a new `numbers_in_source`, and `adds_something` reduced to the empty-reply list and a 2-word floor.
- **Rounds.** `ROUNDS = 2`. Round 2 gets each rejected option and its reason, and "write different shapes".
- **Send.** Recheck age and thread, normalise typography, vary the gap between 3 and 7 minutes.

## 3. Code changes, in order

1. `engine/verify.rs`: `judge_replies()` replaces `unsupported_in_replies()` and `reader::read_reply()` for replies. Only claims typed `number`, `event`, `quote` or `picture` are checked against the source. Keep `is_question()`; delete `EVENT_WORDS` (it would pass "jony ive's still on board"). Add `numbers_in_source(reply, source)`.
2. `engine/reply.rs`: split `generate()` into `gather()` and `write_and_judge(context, feedback)`; `Suggestion` carries the judge's verdict.
3. `autopilot/replies.rs`: `work_on()` gathers once; `judge()` loses the reader call; `pick()` uses `target_score()`; queue expiry.
4. `autopilot/mod.rs`: `reply_checks()` as above; `checks::plain_typography()` maps U+202F and U+00A0 to a space, U+2011 to "-", curly quotes to straight, and rejects long dashes.
5. `providers/router.rs`: the check request names the model that served the writer step, and the router skips it.
6. `store`: `legacy_reply_examples()` excludes autopilot rows; migration adds `autopilot_log.meta` (JSON: kind, lag minutes, parent views and replies at send, writer and judge models, rounds, calls).
7. `asterick.toml`: `max_age_minutes = 30`.

**`prompts/verify_replies.md`**

```
You check replies to an X post before one goes out under a real person's name. You did not write them.

SOURCE is everything the writer could know: the post, the post it quotes, picture descriptions, replies already there, search results. NOTE lines say what the writer could not see.

First, the post: post_sensitive is true when it is about a death, a disaster, an illness, an election, party politics, religion, a court case, harassment, a giveaway or an ad. A figure of speech ("for God's sake") is not.

Then, for each numbered REPLY:
1. claims: only checkable statements of fact, each with a type:
   number (a figure, date or amount), event (something a named person or company did), quote (what someone said), picture (what a picture or video shows).
   Not claims, list nothing: opinions ("that gets exhausting"), questions with or without a question mark ("how would billing even work"), general remarks ("api keys already let you route anywhere"), reactions, jokes, anything about himself. Never turn a question into a statement.
   For each claim copy the exact supporting words from the SOURCE, or "" if there are none.
2. fits: does it answer what THIS post says, not the post it quotes?
3. noise: would readers call it spam, self-promotion or an empty compliment? A short reaction is not noise.

JSON only:
{"post_sensitive": false, "replies": [{"index": 0, "claims": [{"type": "number", "claim": "", "evidence": ""}], "fits": true, "noise": false, "why": ""}]}
```

**`prompts/reply.md`**: replace the opening and the three kinds with:

```
His best replies are short reactions sent early: "That's crazy thing to witness" (12,180 views), "What is this guy doing 😭". Write like the examples below, not like an analyst.
Write 4 options:
1-2. reaction: 3 to 9 words, what he would blurt out reading this.
3. take: one line agreeing or disagreeing with a reason. No story about himself.
4. question: under 12 words, the one a reader wants answered. Not "how will X impact Y".
Only when CONTEXT has a result about this post, swap the take for add: one fact from it.
Start with a capital. No dashes. Do not begin with: {{OPENERS}}
```

Delete "One-word replies get almost no views".

## 4. Tests

- The @ramxcodes post with its nine real options: all nine pass a judge that lists each as an untyped claim.
- "will the 2027 slip give rivals like anthropic a chance…" is never a claim.
- "Gen Z is 15 points higher than millennials, who sit around 29%" fails `numbers_in_source`.
- "635k cached tokens out of 935k" under the GPT 6.3 post, with the Stepfun quote in SOURCE: `fits` false.
- "for God's sake" is not sensitive; "JD Vance says UK's NHS…" is.
- `pick()`: with a 20K-view Kalshi post at 25 minutes, a 1.5K-view post at 4 minutes and two Kalshi replies in the last hour, the second wins; alone, Kalshi still wins.
- Round 2 prompt contains round 1's rejections; search and thread read run once across rounds.
- The judge is not asked on the model that wrote.
- "principal … dec 2 … 200 k" (with U+202F) is sent with plain spaces; a long dash is rejected.
- "Wadu heck" passes `adds_something`; "Real" does not.

## 5. Measure

- Sent and skipped by reason per day, and fresh posts found per hour (the real cap).
- Lag at send, and views at 2 h and 24 h divided by the parent's, by kind, account, lag bucket and writer model.
- Options dropped by the judge by claim type; sample ten a week by hand.
- Profile visits and follows per reply, when readable.
- Stop replying to an account whose last ten replies stay under 0.2% of the parent's views.
