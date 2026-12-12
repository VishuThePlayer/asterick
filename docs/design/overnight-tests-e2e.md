# End-to-end test results (Sonnet)

Run 2026-12-13 on branch feat/x-pipeline-review. First pass on 302ab81, rerun on 5b3289c (sign-off fixes) after rebuilding `target-night`. Test instance on 127.0.0.1:8791 with `data/test-night/e2e.toml` (`dry_run = true`, `[comma] endpoint` = `http://127.0.0.1:9/...`, `web_dir` = a separate UI build in `data/test-night/web`, database = a fresh `VACUUM INTO` copy). The live 8790 was only read (GET). No code change was needed: the server already takes the config path as its first argument. Everything ran as Sonnet. Screenshots: `C:\Users\vishu\AppData\Local\Temp\xpr-shots\e2e\`.

| # | Check | Result |
|---|---|---|
| 1 | Start, migrate to v38, auto-backup (on 5b3289c) | PASS |
| 2 | Every tab, redirects, no console errors, screenshots | PASS |
| 3 | Autopilot API | PASS |
| 4 | Reply path in dry run (draft, auto, stops) | PASS |
| 5 | Posts scheduling in dry run | PASS (with a note) |
| 6 | Settings survive the moves | PASS (one doc gap) |
| 7 | Gemini live call | PASS |
| 8 | Final state | PASS |
| + | Old binary on the migrated copy | PASS |

## 1. Migration and backup
Fresh copy was v37. Started the 5b3289c binary: `backed up the database before migrating backup=data/test-night\backups\asterick-pre-0038-20261212-200550.sqlite`; `pragma user_version` = 38; auto_reply: 14 authors on, 0 searches on (the first pass on 302ab81 had 5 searches on; the sign-off fix removed that). Startup log: `[autopilot] dry_run is on: nothing will be pressed or opened on X`.

## 2. Tabs
Headless Chrome (puppeteer-core), 17 URLs: /x, /x/posts, /x/setup#automation, #accounts, #voice, #projects, /, /projects, /skills, /settings, /jobs, /jobs/jobs, /jobs/tracker, /jobs/runs, /jobs/profile: each `errors: 0` (console errors and page errors). `/x/build-in-public` ended at `/x`; `/x/automation` ended at `/x/posts`. Screenshots saved for each. Page text confirms the moved controls: Automation has "Replies an hour / a day / per account a day", "Replies go out from/until", kinds, gaps; Accounts has the per-account Auto switch ("24 read, 14 with Auto") and reads today; Voice has "Sync now" and "Add a rule"; header has the state pill ("Replies: Auto, Posts: Auto, Reading off, Dry run") and Stop everything. "Resume" shows only while paused.

## 3. Autopilot API (8791)
- GET: mode, limits, ceilings, today, `settings.dry_run: true` present.
- replies PUT mode draft -> 204, mode draft; auto -> 204, auto; off -> 204, off=True. posts draft -> 204; off -> 204.
- `PUT /limits {"replies":{"per_day":50}}` -> 422 `replies per_day must be from 1 to 8, not 50`; `{"per_day":4}` -> 200; `{"posts":{"per_day":9}}` -> 422 `posts per_day must be from 1 to 2, not 9`.
- `POST /stop` -> 204: both channels off=True, `reply_loop.on` False.
- `PUT /authors/xenovacom/auto` and `/searches/1/auto` {"on":false/true} -> 204 each, flags flip and read back.

## 4. Reply path in dry run
Fresh test candidates were inserted into the copy only (X reads are off: no Comma). 
- Draft mode: two rows, `approval` check passed, detail `waiting for your approval (the channel is on Draft)`.
- Auto mode: row 64 `would have replied under @alexocheema: Wonder how much power this setup is drawing lol`, `dry_run` check passed. Comma unreachable; the only Comma errors in the log are read tasks (`x.refresh_own`).
- Stops, by unit test (`cargo test -p asterick-core --lib autopilot`: 87 passed): `quiet_hours_stop_a_send`, `the_daily_cap_stops_a_send`, `the_gap_stops_a_second_send_right_behind_the_first`, `one_reply_to_an_author_a_day_and_the_second_is_a_draft`, `an_account_without_the_auto_flag_only_gets_a_draft`, `a_search_flag_never_overrides_a_watched_account_switched_off`, `a_reaction_is_a_draft_in_auto_and_other_kinds_are_sent`, `a_post_by_ramxcodes_never_reaches_compose`, `a_dry_run_writes_the_dry_run_row_and_calls_nothing`, `the_switch_and_pacing_stop_a_pass_before_any_post_is_read`, `draft_mode_writes_only_inside_the_reading_hours`.
- Live observation of the sign-off fix: in Draft mode with the test config's `[reply_first]` window at 09:00-23:00 and the clock at 01:40 IST, nothing was drafted; widening the window in the test config made the drafts appear.

## 5. Posts scheduling in dry run
A draft that clears every check gave exactly one row: `(69, skipped, draft 102, "would have scheduled for 10:00")`, `dry_run` check passed (10:00 IST is more than 60 minutes after 02:06 IST). The next pass 5 minutes later logged `Idle("no draft clears the checks")` and no second row. Note: this took several tries because the safety layer rightly refused drafts the source did not support (`claims_verified`, `reader_supported`, `reader_embarrass` rows 65, 66, 68), and in Auto only project posts go out on their own; a news draft became an `approval` row (row 67: `only posts about your own projects go out on their own`). The passing draft was a project (episode) draft with text taken from its source.

## 6. Settings survive
asterick.toml key paths vs the inventory (full paths, not leaf names): 120 in the inventory, all present except 8, all listed under "Removed keys" in overnight-report.md (`autopilot.posts.per_day`, `engine.draft_every_minutes`, `engine.sources[].every_minutes/kind/url`, `ship_log.home_feed/remix/remix_every_hours`). New keys: `autopilot.dry_run`, `autopilot.posts.auto_min_score`, `autopilot.replies.auto_kinds/draft_max_age_minutes/per_author_per_day/per_day`, `ship_log.encore/week_plan/weekly_post`. The old binary refuses the new toml (`unknown field weekly_post`), see below. Settings keys: 10 of 14 still used; the 4 gone are `home_feed_state`, `remix_last_at`, `learning.studied_at`, `learning.every_minutes`. Gap: overnight-report.md names none of those four setting keys (it only says learning.auto and every_minutes are unread), nor the two routes `/api/learning/ledger` and `/api/learning/sync/settings`. UI placement: see section 2.

## 7. Gemini
`GET /v1/comma/gemini-status`: `paused: false`. One call: `{"ok":true,"result":{"text":"night test ok","model":"Neon","thinking":"low",...}}`. Counters went from 0 to 1 for `asterick`/day.

## 8. Final state
Live 8790 `GET /api/autopilot`: replies off=True, posts off=True (the old binary has no mode field). asterick.toml: `press = "schedule"`. Read-only query on data/asterick.sqlite: max autopilot_log id 61, 0 sent/posted rows with id > 61. 8791 stopped by PID; nothing left listening on 8791/8792.

## + Old binary on the migrated copy
`target\release\asterick.exe` with its own port (8792), a separate copy of the migrated v38 DB and the old (main) toml, Comma closed. With the NEW toml it refuses cleanly: `TOML parse error ... unknown field weekly_post` (no data touched). With the old toml it starts and serves (`/api/authors` 25 rows), runs its schedulers, and after stopping by PID: `integrity_check ok`, `user_version 38`, posts 1626, niche_authors 103. So rolling back the binary needs the old asterick.toml too (the new keys are rejected).

## Findings to report (not fixed)
1. `fresh_posts` truncates to 5 (`FRESH_LIMIT`) before the age check, sorting by the author's reply history. Five stale candidates still open (up to 2 h) can crowd out a brand-new post, so a fresh post by an author with no reply history is never looked at (seen: 5 stale posts from 3 accounts blocked a 3-minute-old candidate for 8 minutes). Likely to cost replies on the live server too. A fix is to apply the age filter before the limit.
2. A newest-first draft that fails the model checks is skipped and the next one is tried only on the next 5-minute pass (by design, slow, not a bug).
