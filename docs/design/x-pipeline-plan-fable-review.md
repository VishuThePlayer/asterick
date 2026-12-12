# Fable's challenge of the overnight plan (2026-12-12, 23:50 IST)

Advisor only. I read the brief, the review, the runbook, the code and the live database (read-only), and wrote only this file. I did not re-fetch the review's web sources.

## What matters most

1. **The review's delete lists cannot be run as written.** Three of them remove files that Build in public and the reply voice need (a.1). Cut entry points, then let the compiler say what is dead.
2. **Auto-replies get three modes: Off, Draft, Auto. Default Draft, tonight Off.** Auto stays, behind an allow-list and hard caps (a.2).
3. **Drop no tables tonight.** One additive migration, 0038, so the old binary can still open the database.
4. **The server now running on port 8790 is the old binary.** It loaded `press: "post"` and `per_hour: 12` (`/api/autopilot` shows it); only the two off switches hold it. Never switch a channel on there or click Send now or Post now. Test on a copy.
5. **Safety layer and UI first, cuts last and time-boxed.** An unfinished cut stays switched off by config and is listed.

## (a) Disagreements

### a.1 With the earlier review

| Review says | What the code and data show | Do instead |
|---|---|---|
| Delete the voice corpus, drop `voice_corpus` | The table holds his 77 X lines (33 posts, 44 replies), which `with_voice_lines` feeds to replies (`engine/reply.rs:373`) and project posts (`pipeline/project.rs:895`). The 44,297 chat lines reach no prompt: since commit 5663faa the writer drops them once 12 X lines exist | Keep the table, `engine/corpus.rs`, `store/corpus.rs`, `his_voice.rs`, `imports.rs`, the Voice panel. Cut only `voice_check.rs` (0 rows); the 10-minute import loop becomes the existing "Read the folder now" button |
| Delete the learner, including `store/learning.rs` and the rules lifecycle | Retry reasons, edits and choices are written to `rules` and `story_signals` (`store/retries.rs`: `add_rule_line`, `record_signal`) and reach the writers through `learned_prompt` in `store/learning.rs` (`pipeline/project.rs:891`, `reply.rs`) | Keep `rules`, `story_signals`, `store/learning.rs`, `RuleRow.tsx`, Add a rule. Cut the loop only: the study step (`study.md`, `store/study.rs`), reflection (`engine/reflect.rs`, `store/reflect.rs`, `reflect.md`), number-made lessons (`refresh_lessons`), `ledger.rs`, the timer. `learn::run` stays behind "Sync now" for his style defaults and voice profile (`profile.rs`) |
| Delete the news engine files, "each cut independent" | `pipeline/project.rs` is a child of the news pipeline and imports `material`, `review`, `dedupe`, `write`, `improve`, `keep`, `ask_editor`. `editor.rs` includes `editor.md`, `review.rs` `reviewer.md`, `write.rs` `revise.md` and `gifs.tsv`. Project stories live in `stories` and `news_items`. The review also keeps "paste a link, get a take", which is this pipeline | Cut the entry points: `ingest_loop`, `engine_loop`, the 18 sources, `/api/engine/next`, `NewsRow.tsx`, `DraftNextButton.tsx`, the stories fold. Keep the pipeline and those prompts |
| Delete search watch, `xai.rs`, `comma/lib/x-search.ts` | He asked for it and approved the risk. Last 24 h: 29 search reads, 8 errors. The five dev queries made 30 candidates, `crypto min_faves:100` made 52 | Keep all of it. Crypto results become draft-only (a.2) |
| Delete `autopilot/replies.rs`, `worth.md`, `voice_pass.md`, the Automation tab, `StepTimeline`, `trace.rs`, `store/steps.rs` | Override 1 keeps unattended work, and the timeline is its audit | Keep. Add modes and caps. The feed moves to Posts as "Log" |
| Two routes, two providers | Relay allows 60 calls a day; since 23:42 one Gemini key gives 20 Flash calls a day. The router sits under every pipeline | Do not touch routing tonight |
| Delete `shiplog/timing.rs`, `formats.rs` | `plan_slot` uses `Timing`; the project pipeline calls `with_formats` | Keep `timing.rs`. Reduce `with_formats` first, then delete `formats.rs` |
| Reviewer and Full gate | Agree: 43 to 56% against a bar of 70% | Delete. The interim gate becomes the only gate |

Since the review: 30 autopilot replies, 23 under @Kalshi, 4,469 views, 9 likes, 1 reply back. Median views: his own replies 58 (45 of them), autopilot's 69. Views come from the parent post and say nothing about quality.

### a.2 With override 1 (auto-replies stay)

The override stands; nothing is deleted. I object only to auto-send as the default.

- **Risk.** X's automation rules name "scripting the X website" as grounds for permanent suspension ([rules](https://help.x.com/en/rules-and-policies/x-automation)). The review cites 42,000 accounts removed in July 2026 for "automating replies using chatbots" ([Search Engine Journal](https://www.searchenginejournal.com/x-live-tweets-its-fight-against-chatbot-spam-in-real-time/)). Comma presses Reply through the Chrome debugger. At stake: a 2021 account, a new Premium subscription, a fresh bio.
- **Growth.** One day of data shows nothing either way. 16 of the 19 replies with a recorded kind were `reaction`, the "Wadu heck" class. The per-author limit was dropped today; 23 of 30 under one account is the result.
- **For auto, which the review underrates: speed.** Auto replies went out 12 to 14 minutes after the post on average. Two sessions a day cannot do that.
- **His time.** Tapping Send on 8 judged drafts takes a few minutes. Draft keeps almost all of the saving.

**Recommendation.** Mode per channel: Off, Draft, Auto. Draft runs the whole pipeline and stops before the press: the reply is logged as `skipped` with an `approval` check and shown on Today with Send (the existing `send_for_you`). It stops writing while 5 drafts wait. Draft is the default; both channels stay Off tonight (the existing off switch wins over the mode). When he turns Auto on, these apply:

| Limit | Default | Why |
|---|---|---|
| Per hour | 2 (was 12) | The real peak on 12 December was 5 |
| Per day | 8 (new) | Tuitbot ships 5 with approval. With one Gemini key the strongest free model has 20 calls a day, and a sent reply took 2 to 3 |
| Per author per day | 1 (new, auto only) | 23 of 30 under @Kalshi |
| Gap | 20 to 40 minutes, random | 3 to 7 reads as a machine |
| Quiet hours | Sends 09:30 to 22:30 IST. Reading 09:00 to 23:00 (was all day) | He cannot watch at night; night reads buy nothing |
| Kinds | `add`, `take`, `question` auto-send. `reaction` is draft-only | The reply he flagged as nonsense was a reaction. Draft still offers them |
| Post age | 30 minutes for auto; 2 hours for drafts | A draft he sees late is still usable |
| Reach | 1,000 views or 5,000 followers, as now | Unchanged |

**Niche-only targets.** A list, not a regex (`NICHE` in `autopilot/mod.rs` matches "crypto", "markets", "apps", "local"). New column `auto_reply` on `niche_authors` and `x_searches`. Auto sends only under a post whose account or search has the flag; any other target can only become a draft. Enforced in `replies::eligible` and again in `send`. Defaults: on for the 14 accounts between 6,000 and 250,000 followers that I read as AI and dev (he should check them) and the five dev searches; off for @sama, @OpenAI, @AnthropicAI (a reply drowns there), @Kalshi, @WatcherGuru, @Ledger, @DiscussingFilm, @xQc, @xQc_dailyy, @NakavtKO and the crypto search. Nothing is unwatched or paused: those still give him drafts.

**Never-reply list.** Enforced today where candidates are read (`store/authors.rs`). Add a second check just before the press in `send` and `send_for_you`, and a test that a post by ramxcodes never reaches `compose`.

**Kill switch.** One "Stop everything" button in the X header on every tab: both channels Off, reading off. Auto also stops itself on a failed press, an X wall, two replies that never turned up (these exist), the daily cap, 3 of the last 5 auto replies under 5 views after an hour, and 18 hours without him opening X Manager (it falls back to Draft). `enabled = false` in the toml stays the hard off.

**Ceilings.** The toml holds them (`per_hour = 2`, `per_day = 8`). The UI sets values at or below them, stored in the `settings` table. Raising a ceiling takes a file edit and a restart.

**Posts.** Same three modes. Draft is the default: he approves, Comma schedules through X at least 60 minutes ahead. Auto schedules project posts that clear the 8.5 bar, 2 a day, 4 hours apart (his numbers).

**UI toggles.** Header: Stop everything. Today: the mode control for Replies with "3 of 8 today", and for Posts with the next slot. Setup, Automation: caps, hours, kinds, gap, reach, dry-run state. Setup, Accounts: the Auto flag per account and per search, the reading switch and cadence, the never-reply list.

### a.3 Overrides 2 and 3

Agree with both. For override 3, no file in `comma/` or `jobs/apps/api/src/gemini-web.ts` changes tonight.

## (b) Open questions, answered

1. **Drop dead tables tonight?** No. Nobody sees the gain, and it removes the way back. Write the drop list into the report for a later 0039.
2. **Stop the running server?** No. Build the release into a second target folder and give him the morning commands: stop the old server, start the new one.
3. **Use the chat lines in prompts?** Leave the rule as it is (X lines first). Show in Setup how many lines of each source are in use.
4. **Is a real send needed for a test?** No, although he allowed it. The fake hands in the unit tests and the dry run cover every branch.
5. **The 28 old news drafts (22 expired)?** Keep them in a closed fold on Posts.
6. **Follower band or list for the niche?** List. The smallest watched account has 6,344 followers; the review's 500 to 20,000 band would empty the list.
7. **Auto backup?** Yes: the binary runs `VACUUM INTO` before any pending migration. He starts the new binary himself, so the backup must not depend on an agent.

## (c) Improvements

- **Inventory and baseline first.** List every route, toml key, `settings` key and keyboard shortcut, and diff at the end: that is the proof for override 2. Run the builds and tests on the untouched branch, so old failures are not blamed on tonight.
- **One owner per shared file.** `asterick.toml`, `migrations.rs`, `engine/mod.rs`, `store/mod.rs`, `main.rs`, `scheduler.rs`, `tasks/handlers.rs` and `routes.rs` are edited by the Rust agents in sequence, never in parallel. `App.tsx` and `places.ts` belong to the UI agent. So Rust work is one chain (A, then C) and the UI is the only parallel track.
- **Toml and binary move together.** The settings use `deny_unknown_fields`, so the old binary will not start with new keys. Put that in the morning notes.
- **Time box.** Cuts stop at 04:30 IST whatever is left.

## (d) The plan for tonight

Migration: one, `0038_autopilot_safety.sql` (two `ADD COLUMN` and the default flags). Backup points: B0 before step 1 (`VACUUM INTO data/backups/asterick-pre-night-<time>.sqlite`; the WAL is 12 MB, so a file copy is not a backup); B1 made by the new binary itself before 0038.

Steps 1 and 2 run in parallel against this contract: `GET /api/autopilot` gains `mode`, `limits`, `ceilings`, `today` and `dry_run`; `PUT /api/autopilot/{channel}/mode`; `PUT /api/autopilot/limits`; `POST /api/autopilot/stop`; `PUT /api/authors/{handle}/auto`; `PUT /api/searches/{id}/auto`. `/switch` stays.

| # | Step | Cuts or adds | Keep list hit? | Model | Runs |
|---|---|---|---|---|---|
| 0 | Baseline, B0, inventory | Nothing | No | Haiku: mechanical | First |
| 1 | Safety layer. **Override changes this** (review: delete) | Adds modes, caps, `auto_reply`, quiet hours, kill route, dry run, auto backup, 0038. Files: `autopilot/{mod,replies,posts}.rs`, `store/{autopilot,authors,searches}.rs`, `server/autopilot.rs`, `main.rs`, `asterick.toml`. Sets `draft_every_minutes = 0`, `remix = false`, `home_feed = false`, reading window | No | Sonnet: multi-file Rust | Worktree A |
| 2 | UI: three tabs | Removes tabs Suggestions, Build in public, Automation as pages; `NewsRow`, `DraftNextButton`, `FormatsPanel`, the sync schedule, daily bars, heat map, reviewer score, ledger, judge test | No: every control moves (below) | Fable: UI and taste | Worktree B, parallel with 1 |
| 3 | Merge A, then cuts in one worktree, one commit each, `cargo test` after each | See 3a to 3e | | Sonnet | Worktree C, after 1 |
| 3a | Remix, home feed, formats | `shiplog/remix.rs`, `engine/home.rs`, `feed_loop`, `formats.rs`, `remix_breakdown.md`, routes `/api/shiplog/remix`, `/api/learning/formats` | No; `with_formats` reduced first | | |
| 3b | Learner loop | Files in a.1; routes `/api/learning/sync/settings`, `/api/learning/ledger` | No: `rules`, `learned_prompt`, corrections, style defaults, voice profile stay | | |
| 3c | Reviewer, Full gate | `engine/reviewer.rs`, `store/reviewer.rs`, `server/calibrate.rs`, `autopilot/gate.rs`, `reviewer_pairs.md`, route `judge`, `/api/learning/reviewer*` | No: `reviewer.md` stays (project marks) | | |
| 3d | News entry points. **Override and dependency change this** | Loops, sources, `/api/engine/next`; then whatever rustc reports dead | No: pipeline, `material`, `review`, `dedupe`, `editor.md` stay | | |
| 3e | Voice check; import loop to a button; thread, week, encore off | `voice_check.rs`, `voice_check.md`, `/api/voice/check` | No: corpus stays | | |
| 4 | Merge B and C; check every `/api/` string in `ui/src` against the route table; release build to a second target folder | | | Haiku, then Sonnet for conflicts | After 2 and 3 |
| 5 | Tests, report | | | Below | Last |

Not cut tonight: replies autopilot, posts gate, judges, timeline (override 1); search and xAI (his decision); voice corpus (a.1); routing (risk); every table; phone, chat, Job Manager.

### UI plan

- **Header.** Tabs Today, Posts, Setup. On the right a state pill ("Replies: Draft, Posts: Draft, Reading on"), which replaces the status line, and Stop everything.
- **Today (`/x`).** (1) Build in public: the story card. (2) Replies: mode control and count; drafts that passed every check first, with Send, Edit, Write again, Dismiss with a reason, "How this was made"; then other fresh targets; paste a link. (3) Your live posts and On X.
- **Posts (`/x/posts`).** Scheduled on X; Log (with a Dry run filter); medians and the post table; story history; old drafts fold.
- **Setup (`/x/setup`).** Four sections: Automation, Accounts and searches, Voice and rules, Projects.
- **Redirects and shortcuts.** `/x/build-in-public` goes to `/x`; `/x/automation` to `/x/posts`. `places.ts` lists the three tabs. Shortcuts keep their keys and go on the shortcut sheet: arrows, E, R, T, H, S, Ctrl+Enter, Esc on the story card; Ctrl+Z; G then X.

| Control today | Lands in |
|---|---|
| Automation: Replies and Posts switches | Today, as the mode controls |
| Automation: limits, pause reason, Resume | Setup, Automation; the pause reason and Resume also in the header pill |
| Automation: read and reach chips | Setup, Accounts |
| Automation: feed and timeline; scheduled posts | Posts: Log; Scheduled |
| Build in public: posting bar, story, "what could be posted" | Today |
| Build in public: Projects, History | Setup, Projects; Posts |
| Setup, What it learned: rules, Add a rule, Sync now | Setup, Voice and rules |
| Setup, Your voice: sources, upload, delete | Setup, Voice and rules |
| Provider keys and models | `/settings`, untouched |

**Build in public, kept visible:** the plan; 2 or 3 versions side by side with marks against 8.5; choose, edit, rewrite one version; Retry with a reason and the retry history; the picture, only when the plan asks for one; intro order (account intro and the pin hint, then project intros); "what could be posted today"; "1 of 2 today" and the next slot; History.

### Dry run

None exists for replies or scheduling; the only one is `verify_draft?dry_run` in `routes.rs`. Every press goes through one trait, `Hands::compose` (four call sites: `replies::send`, `send_for_you`, `posts::press_with`, `press_for_you`). Add `[autopilot] dry_run` and a `DryHands` wrapper built in `main.rs` that never calls Comma and returns a new `HandsError::DryRun`. The compiler then forces all four sites to handle it: write a `skipped` log row with a `dry_run` check ("would have replied", "would have scheduled for 14:15"), no pause, no draft change. That needs no schema change. `Composer::compose` returns `None` in dry run.

### Test plan

Test instance: the merged build on port 8791, a `VACUUM INTO` copy of the database, `dry_run = true`, and `[comma] endpoint` pointed at a closed port, so nothing there can reach X. The one live reply pass needs X reads: open the endpoint for it only after the `DryHands` unit test passes. `x_compose` is called from two places only (`Hands` and `Composer`), and both are then dry.

| Check | How | Model |
|---|---|---|
| `cargo build`, `test`, `clippy`; UI typecheck and build; Comma `vitest` | Compare with the baseline | Haiku |
| 0038 on the copy; row counts before and after; old binary opens the migrated copy | Script | Haiku |
| Every route, key, setting and shortcut is present or listed as moved | Diff against step 0 | Haiku |
| Each tab loads; redirects work | Headless Chrome captures of 8791, as `shots.rs` does | Sonnet |
| Reply path in dry run: draft, judge, the `dry_run` row. Off sends nothing. Caps, quiet hours, per-author, `auto_reply` and ramxcodes each stop a send | Unit tests with the fake hands (`replies.rs`, `posts.rs` have them), then one live pass on 8791 with a pasted link | Sonnet |
| Posts scheduling in dry run: one approved draft gives one `dry_run` row with a slot at least 60 minutes ahead, and no second row on the next pass | 8791 | Sonnet |
| Stop everything turns off both channels and reading | 8791 | Haiku |
| Gemini: one `gemini_web` call through the job engine on 8787; a CAPTCHA pause is recorded, not forced | One call | Sonnet |
| Final state: both channels Off, `press = "schedule"`, no new sent row in the live `autopilot_log` | Read-only query | Haiku |
