# Fable's sign-off on what was built (2026-12-13, 01:30 IST)

I wrote `x-pipeline-plan-fable-review.md`. This is my check of the build against it. I read the report, the backend test results, the two UI documents, the commits `e9959ca..HEAD`, the safety code, migration 0038, `asterick.toml` and the screenshots. I edited no code and did not touch ports 8790 or 8791.

**Short answer: I am OK with it, with five changes before he switches anything on.** Two of them are safety holes. One of those two is my own plan's mistake.

## Verdict by area

| Area | Verdict | Why |
|---|---|---|
| Safety layer | OK with changes | Modes, caps, the second never-reply check, the kill switch and the dry run are built as planned, and better in places. Changes 1 and 2 below |
| Defaults and limits | OK with changes | The numbers are the plan's. Quiet hours are only half built (change 4) |
| Cuts | OK | Every file on the keep list is still there. `comma/` and `jobs/` have no diff. No table dropped |
| UI | OK with changes | Calm, three tabs, every control reachable. One fallback is dangerous (change 1) |
| Tests | Not signed off yet | The end-to-end run is still going, and three checks from my plan were not run (change 6) |

## What I checked and accept

- **Dry run.** `x_compose` is called from two places only (`autopilot/mod.rs:1045`, `xlab/publish.rs:176`). Both sit behind traits that `DryHands` replaces in `abilities/x.rs` and `main.rs`. `HandsError::DryRun` is handled at all four press sites.
- **The agents' decisions.** Draft or Auto switching the channel on is fine, because Auto asks first (`ChannelCard.tsx`). An unflagged post or a repeat author becoming a draft is what I asked for. "Every limit is a ceiling" is stricter than my plan and right. Falling back to Draft on low reach, not pausing, is fine: Draft sends nothing and the card says why.
- **Cuts that were held back.** Keeping the ledger writer, the draft context in `store/reflect.rs` and the `news.rs` items was correct. The live database has no queued task of a removed kind, so the "nothing handles X tasks" note will not bite.
- **The UI's own tokens, no Tailwind.** Agreed.
- **Auto backup.** `backup_if_pending` runs `VACUUM INTO` and an integrity check, and refuses to migrate without a backup. It has tests.

## Changes, most important first

**1. The new UI can switch on the old autopilot.** In `ui/src/x/pilot.ts`, `useSetMode` falls back on a server without modes: choosing Auto calls the old `/switch` with `on: true`. The server on 8790 is the old binary with `press: "post"`, `per_hour: 12`, no daily cap and no allow-list. The confirm text promises caps and flagged accounts, which that server does not have. Today `web/dist` is still the old build (22:53), so nothing is exposed yet. The moment the UI is built into `web/dist` while the old process runs, it is.
Fix: refuse Auto on a server without modes, as Draft is already refused. Stop the old server before building the UI.

**2. A flagged search lets Auto reply to anyone. This was my plan's error.** `auto_reply_allowed` (`store/authors.rs:673`) allows a post when its account is flagged or the search that found it is. Migration 0038 flags five searches. So Auto can reply to any author whose post matches "rust" or "ai agents", including watched accounts he has switched off (@sama, @OpenAI and @AnthropicAI will match "claude code"). The review quoted X's automation rules: automated replies "based on keyword searches alone" are not permitted. That is this path exactly.
Fix: remove the `UPDATE x_searches SET auto_reply = 1` statement from 0038 (safe: the live database is still at version 37), so search finds are draft-only until he flags a search himself. In the query, a watched account with the flag off must win over a search with it on.

**3. The morning hand-over is not written down.** `docs/RUNBOOK.md` is unchanged and still starts `.\target\release\asterick.exe`, the old binary, which will refuse the new toml. The new one is in `target-night\release\`. The report says the two "must move together" but gives no commands.
Fix: a morning section in the report and the runbook, in this order: stop the old server, build the UI, start the new binary, check the pill says Off, Off. Both channels will come up Off (the off switches are set in the live database).

**4. Quiet hours cover only half the reading.** `[reply_first]` is now 09:00 to 23:00, but the search watch has no window (`engine/search.rs` `run_next` checks the off switch only), so it calls X's undocumented search endpoint all night. Draft mode has no hours either (`replies::tick` checks the send window only in Auto) and no daily count, so search finds are drafted at night for a reader who is asleep, on one Gemini key.
Fix: the search watch obeys the reading window. Draft writes only inside it.

**5. A tab left on screen counts as him.** `useSeenInXManager` pings every ten minutes while the page is visible. A foreground tab on a machine he walked away from keeps Auto alive past 18 hours. The report lists this as known.
Fix: ping on real input (pointer or key), at most once every ten minutes.

**6. Tests still owed from my plan.**
- The old binary opening a migrated copy. This is the rollback path and nobody ran it.
- 0038 was applied by a Python script. The new binary's own backup-then-migrate start has only unit tests until the 8791 run reports.
- The inventory diff covered routes, toml keys and settings keys, not keyboard shortcuts.
- Stop everything, the reply and posts dry runs, the Gemini call and the final-state check are pending with the end-to-end run. I have not seen results.

**7. Small.**
- The comment block above `[autopilot.posts]` still says autopilot "starts on" and presses Post at once. He edits ceilings in this file; it should say Draft is the default.
- The story plan is folded. Fine once he has chosen; I would open it by default on a story he has not decided yet, since the plan step was his request.

## Missed from my plan

Only what is listed above: quiet hours for searches (4), the morning commands (3), the old-binary check and the shortcut diff (6). Everything else in the plan was built.
