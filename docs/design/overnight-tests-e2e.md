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

## Click test at HEAD

Work order A2, run on 13 Dec 2026 at `f48cd65` (branch `xpr/work-order`): the release binary built from it into `target-wo` (crates last changed at `1e71379`; `f48cd65` changes only the UI), the UI built from it into `data/test-night/web-head`. Server on 127.0.0.1:8791 with `data/test-night/clicks.toml` (from `e2e.toml`): `dry_run = true`, database a fresh `VACUUM INTO` copy (`clicks.sqlite`), Comma at a closed port (127.0.0.1:9), and every model endpoint at a closed port with unset key names, so no model call could leave. Fixtures from `clicks_fixtures.py` (F1 @alexocheema and F2 @Kalshi with a Draft approval row, F3 @sahill_og without; every other candidate expired so the three are the list). Script `data/test-night/clicks.mjs` (puppeteer-core, headless Chrome, controls by role and accessible name); raw requests and errors in `data/test-night/clicks-result.json`. Server stopped by PID after the run.

Finding fixed on the way (`f48cd65`): Setup crashed on any section change in current Chrome. Its scroll-to-top effect returned `scrollTo`'s result, which Chrome now makes a promise; React called it as a cleanup ("destroy is not a function") and unmounted the page, so `/x/setup#accounts` showed no switches. Script-side fixes (not UI bugs): wait for controls instead of network idle (the event stream never idles), and find the Save button by its text rather than its inner sizer span.

All 12 rows pass on the final run:

| # | Result | Evidence |
|---|---|---|
| 1 | pass | pill "Replies Off, Posts Off, Reading on"; the Dry run link shows |
| 2 | pass | `PUT /api/autopilot/replies/mode {"mode":"draft"}` 204; pill "Replies Draft"; Ready to send shows the cards for @alexocheema (F1) and @Kalshi (F2) |
| 3 | pass | Auto opens the alertdialog "Turn on Auto for replies?" with no request; Keep Draft: still none; Turn on Auto: `{"mode":"auto"}` 204; Draft again: 204 |
| 4 | pass | F1 Send: `POST .../9900000000000000001/send` 502 `Dry run: nothing was sent; would have replied under @alexocheema: ...`; the UI shows the text, no page error; the copy gains autopilot_log row 64 for F1, `skipped`, with a `dry_run` check. Comma is a closed port, so no `x_compose` could happen |
| 5 | pass | F2 Edit, "how long ... set up" changed to "how fast ... price in", Send: body `{"text":"F2: how fast did that take to price in?"}`; the new `dry_run` row carries that text |
| 6 | pass | F3: opened "2 options", Dismiss, reason "nothing to add": `POST .../dismiss {"reason":"nothing to add"}` 204; `reply_candidates.state = 'dismissed'`, `dismissed_why = 'nothing to add'`; the row is gone |
| 7 | pass | "Replies a day" 50: the bound shows and Save sends nothing (blocked in the UI); the same body by `fetch` from the page: 422 "replies per_day must be from 1 to 8, not 50"; 4: 200, after reload the field says 4 and Today says "of 4"; reset to 8: 200 |
| 8 | pass | "Auto replies under @Kalshi": `PUT /api/authors/Kalshi/auto {"on":true}` 204, reads checked; `{"on":false}` 204, reads unchecked |
| 9 | pass | Stop everything: `POST /api/autopilot/stop` 204; pill "Replies Off, Posts Off, Reading off" |
| 10 | pass | `/x/posts`, Log, Dry run: the F1 row and the edited F2 row show |
| 11 | pass, with a note | no page error, no unexpected failed request (159 API requests). The only console errors are "Failed to load resource" lines for 502s: the two dry-run sends, and 15 polls of `/api/jobs/*` answering "the job engine is not running" because the test deliberately leaves the job engine unconnected (one more such line during step 7's reload, whose request was cut off before it was recorded); plus the 422 of step 7's own fetch |
| 12 | pass | live database `autopilot_log` max id 61 before and after; 8791 stopped by PID |
