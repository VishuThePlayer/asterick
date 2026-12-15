# X pipeline: decisions on the 2026-12-15 audit (made autonomously, owner asleep)

Source: `x-pipeline-audit-2026-12-15.md` (Fable, 0ffc50a). Rule from the brief: where advice conflicts with the owner's own decision, the owner wins; build the safest version that respects him and record the objection.

| Audit item | Decision | Reason |
|---|---|---|
| 1. Make the UI true about `auto_reply_any` | **Do** | A pure correctness fix: four screens claim "only flagged accounts" while the owner's switch sends to any account that passes. No conflict with his choice. |
| 2. Narrow the niche word list (drop crypto/markets) | **Don't do; objection recorded** | It changes which posts count as his niche, which is his call. He added the crypto search himself and turned on "send any reply that passes" on 2026-12-15. Objection: crypto bait posts are the most likely place for an automatic reply to embarrass him, and 181 of 431 candidates come from that search. Ask him. |
| 3. Remove or pause the crypto search | **Don't do; objection recorded** | The audit itself says it needs the owner's nod. Same reasons as item 2. |
| 4. Confirm the watched accounts are back | **Do, at the next start** | Verification only (the revive shipped in 3a15c90). |
| 5a. A cheaper reader for `worth` (Flash first) | **Do** | It saves Claude quota and changes no owner rule. Rules kept: Sonnet/Opus only, never Haiku, judge Opus. |
| 5b. Put caps on Claude routes | **Don't do** | The owner said "no cap on Relay" (2026-12-14). |
| 6. Show when Auto falls back (`seen_at + 18 h`) | **Do** | Display only; the guard is unchanged. |
| 7. Smoke check: Gemini web | **Do** | The smoke check reports Gemini web as INFO while `reply`/`quote` still name `comma:gemini-web`. Make it a real check until the AI Studio cutover (phase 4) removes those steps. |
| 8. Why no post draft is made | **Investigate (read-only), report** | It needs Relay quota and live data. Do the read-only part now. |
| 9. Remove dead configuration (the `judge` route, the Home-timeline fact, stale toml comments, learning rows) | **Do, carefully** | Dead config misleads. Note that `judge` holds the owner's Opus-only rule: keep the rule's effect on the `check` route before removing the dead `judge` route. A migration takes the next free number after 0052 (reserved for AI Studio), so 0053. Back up the DB first. |
| 10. Write the table drop list | **Do (doc only)** | Doc only; no drop migration tonight (the plan said drop no tables). |
| 11. Later features | **Don't do** | Out of scope; owner's choice. |

**Constraints tonight:**
- The PC is low on RAM (0.4–3.4 GB free; the ChatGPT app holds several GB). Claude Code stopped Asterick twice.
- **Builds only with `-j 1`, `CARGO_INCREMENTAL=0`, and only while at least 3 GB is free.** No live restarts: Asterick stays down until the owner frees memory (the harness instruction).
- Step 4 (the full Sonnet tester pass, checklist §7 of the audit) runs once memory allows.

## Done on `fix/x-audit` (items 1, 5a, 6, 7, 8, 9, 10)

- **1.** `autoAskWords` (ChannelCard) follows the "send any reply that passes" switch; turning the switch on asks first (same box as Auto); the Auto column and notes on Setup > Accounts and the Replies card say it has no effect while it is on, and the column is greyed.
- **5a.** `worth` pins `gemini:gemini-3.5-flash` first (`replies.rs`, `WORTH_FIRST`); if Flash errors for any reason the `check` route reads it as before. Not Claude, no cap added; the judge (Opus, `chat_judging`) is untouched.
- **6.** `GET /api/autopilot` has `auto_falls_back_at` (`seen_at + 18 h`, null before the first open); one line on the Replies card while on Auto. The guard is unchanged.
- **7.** `scripts/smoke.sh`: Gemini web health is a real (FAIL) check while any non-comment line of `asterick.toml` names `comma:gemini-web` (three do today: reply, quote, chat models). INFO again once the phase 4 cutover removes them.
- **9.** `Purpose::Judge` and its `judge` route are gone (code, rules, presets, UI, toml). Its Opus-only effect lives on `check`: the router's `chat_judging` skips any step weaker than the writer or light (so with Sonnet writing only Opus judges), `CHECK_ROUTE` leads with Opus, and the `WeakJudge` warning stays. A test (`the_default_judges_are_opus_first...`) pins "only Opus may judge Sonnet" on the default `check` route. An old `asterick.toml` that still has `judge = [...]` loads (the key is ignored with a warning). The Home timeline fact, the stale toml comments and `ShipLog.feed` are removed. `learn` was checked: it still has a code default route and tests, but nothing issues a request with it either; it is left (not asked for) and listed in the drop doc. **Migration `0053_dead_config.sql` is written and tested but NOT listed in `store/migrations.rs`**: the list is positional, so listing it now would make it version 52 and steal the reserved 0052's slot (or, with a placeholder, make a database skip the real 0052 forever). List it right after 0052 lands. The server tolerates the leftover rows meanwhile (an unknown saved route is skipped on read and dropped on the next save; the unread settings rows do nothing).
- **10.** `x-pipeline-table-drop-list-2026-12-15.md`.

## Item 8: why no post draft was made (read-only)

Database opened with `mode=ro`. Stories 2974 (2026-12-13) and 2975 (2026-12-14), both Asterick `shiplog` stories.

- `story_verdicts` has **0 rows** for them, and 0 rows in all. That is not the cause. `record_verdict` is called only by the news pipeline (`engine/pipeline.rs:497,521`), never by the project pipeline (`engine/pipeline/project.rs`), so project stories never write a verdict. Their record is `story_versions`.
- Both stories reached the writer and got three versions in each of two rounds (`story_versions`: 6 each, 12 in all). No version cleared the 8.5 bar (`PROJECT_MIN_SCORE`): the scores are 5.05 to 6.9 (best: 2975 round 1, a question, 6.9). The weak axes in every version are voice (4 to 7), shareability (3 to 5), replyability (3 to 7) and risk (2 to 4); grounding (8 to 10) and specificity (6 to 8) are fine. One version (2974 round 2, story) failed a check before it was scored: "says what asterick is in 2 words; it takes 3 to 15". The engine note is the same for both: "no version passed the checks and the 8.5 bar".
- So the cause is the bar against what the writer makes from the facts it is given, not a missing draft step. The facts are the problem to look at next.
- How "the number" is chosen (`shiplog/collect.rs`): it is not chosen by interest. `project_work` reads `git log` newest first; for each commit `sort_numbers` keeps every sentence of the subject and body that `numbers_in` accepts (4 to 40 words, starts with a capital or digit, no backticks, a number with a unit or a count), up to `MAX_NUMBERS = 8`, with at most 2 more from added lines of design notes. A sentence is a whole commit-body sentence, so it reads like an implementation detail ("A tab change fades the new page in over 250 ms with a 4 px rise and no exit ..."). The pick log (`made_stories.thinking`, `pick.rs:169`) shows only `numbers[0]`, the newest commit's first such sentence, which is why it looks arbitrary; the planner model sees up to 8 and writes its own "number" in `story_plans.number` (for 2974 a different one: "A third of today's checked posts were skipped only because a video did not load"). Nothing ranks the sentences by how interesting a number is to a reader, or checks that the plan's number is one of the collected ones.
- Not done here: `docs/design/retest/p7.py` needs Relay quota and a live server (Asterick is down). Suggested next steps for the owner: rank `numbers` (a before/after or a user-visible effect first, `before_after` already exists), and look at whether voice and shareability at 4 to 5 are the model or the 8.5 bar.
