# Overnight report: X pipeline review (2026-12-12/13)

Finished 13 Dec 2026. Everything is on branch `feat/x-pipeline-review` (not pushed, not merged to main). Both autopilot channels are still OFF on the live server, and `press = "schedule"`. Nothing was posted, replied to or scheduled on X.

## Summary for the owner
- **Kept (your overrides):** autopilot, automatic replies, scheduling, one-tap Send, reply drafting and the judges, search watch, the voice corpus, the learner tables, the project pipeline, routing, every table, Comma with its Gemini integration.
- **New safety layer:**
  - Off/Draft/Auto per channel (Draft is the default);
  - ceilings of 2 an hour, 8 a day and 1 per author a day, with a 20–40 min random gap;
  - quiet hours (sends 09:30–22:30, reading 09:00–23:00);
  - only allow-listed accounts auto-send; reactions and searches are drafts only;
  - a second never-reply check before every press;
  - Stop everything, and fallbacks to Draft (low reach, or 18 h without you);
  - dry-run mode, and an automatic backup before migrations.
- **Cut:** remix, the home feed, formats, the learner loop (study, reflect, timer), the reviewer and Full gate, the news drafting loops with their 18 sources, the voice check and the import loop. 15 files and about 7,500 lines are gone, plus one crate. No table was dropped.
- **UI:** X Manager is now Today / Posts / Setup, and the whole app has a calmer design system. Every control moved somewhere you can still reach it.
- **Tests:** everything green (below), including a real Gemini call through Comma.
- **To switch over in the morning:** follow docs/RUNBOOK.md, "Switching to the new build (13 Dec 2026)". The new binary and the new asterick.toml must move together.

## Decisions made for the owner
| # | Decision | Reason |
|---|---|---|
| 1 | Both autopilot channels switched off through `PUT /api/autopilot/{posts,replies}/switch {"on":false}` at the start | Hard rule: autopilot stays off overnight |
| 2 | `press = "post"` changed to `press = "schedule"` in asterick.toml (commit 11eeb3c) | Hard rule |
| 3 | Work on branch `feat/x-pipeline-review`, cut from main at e9959ca | Hard rule: feature branch only |
| 4 | Owner, in chat during the run: auto-replies or anything switched off may be switched back on if a test needs it. Dry runs stay the default, and every switch-on is logged here | Owner's later instruction narrows the brief's hard rule |
| 6 | Followed Fable's plan as written (docs/design/x-pipeline-plan-fable-review.md): no table drops, modes Off/Draft/Auto with Draft as the default, voice corpus, search and learner tables kept | Its evidence shows the review's delete lists would break Build in public and the reply voice the owner asked for |
| 7 | Database backup B0 with VACUUM INTO: data/backups/asterick-pre-night-20261212-2354.sqlite (integrity ok, v37) | Plan step 0 |
| 8 | The UI's "Remix a viral format" button is removed along with remix (step 3a). The owner said removals are fine when justified, and he doesn't need a removal list | The remix route is cut, so the button would only fail. "Make today's ship log" stays |
| 9 | Kept the UI agent's new `ModeSwitch` instead of reusing `SegmentedControl` | SegmentedControl changes value on arrow keys, which could switch to Auto by accident |
| 10 | Owner, during the run: installing libraries is allowed. Sent the UI agent back for a polish pass that may add MIT-licensed dependencies (charts, affectui components), but no wholesale Tailwind or shadcn conversion | A wholesale conversion is a restyle of every page, not a polish, and risks the night's other work |
| 11 | Owner, during the run: "the UI looks noisy, revamp the whole project with those libraries". Started a fresh Fable (high effort): it writes an honest critique first (docs/design/ui-revamp-critique.md), then picks a direction (keep our tokens, or adopt Tailwind and shadcn so the listed libraries can be used directly) and revamps every page. No code from horizonx (paid only) or kobra (personal-use license) | The owner allowed a full restyle; a fresh critic avoids the first agent's bias toward its own work |
| 13 | Accepted Fable's sign-off fixes, including searches drafts-only by default (overrides the plan's 5 searches on) | Safer reading of "niche-only targets" and X's rules; you can switch a search on yourself |
| 14 | Fixed the tester's finding: autopilot read only the UI's first 5 fresh posts, so 5 stale ones could hide a new post for up to 2 h (14c8d8e) | A real bug in the reply path, small and covered by a new test |
| 12 | Owner: kobra may be used (his personal project fits its personal-use tier); horizonx ideas may be rebuilt in our own code (no copying its paid code) | Owner's explicit permission |
| 5 | Ran the UI library vetting in parallel with Fable's Phase 0 (Sonnet) | It does not depend on the plan, and running it now saves time |

## Model choices
| Agent | Model | Why |
|---|---|---|
| Phase 0 challenge | Fable, high effort | Architecture and judgment, as the brief requires |
| UI library vetting | Sonnet | Web reading plus a judgment of fit with the stack; no taste-level design work |
| Step 0: baseline and inventory | Haiku | Mechanical: run builds and tests, grep routes, keys and shortcuts |
| Step 1: safety layer (worktree A) | Sonnet | Multi-file Rust: modes, caps, migration 0038, dry run, API |
| Step 2: three-tab UI (worktree B) | Fable | The whole UI and taste, as the brief requires |
| Whole-app UI revamp | Fable, high effort | Taste and a full design system across every page |

## UI libraries (see ui-libraries-vetting.md)
- Use: affectui.com (free MIT single-file components; we'll take ideas from the Approval Card, Tool Call Card and Agent Monitor patterns) and transitions.dev (MIT easing and duration values go into our tokens).
- Ideas only: libraries.dev, bencho.dev, boardui.com, beui.dev, uiarc.dev and evilcharts.com, because they need Tailwind or shadcn, or their license is unclear.
- Skip: horizonx.so (paid only) and kobra.systems (free tier is for personal use and it needs Tailwind).
- Accounts created: none. No site needed one.

## One Gemini key (owner's request during the run)
- Asterick: `[providers.gemini] key_envs = ["GEMINI_API_KEY"]` and the matching code default (commit 932fe57, on the feature branch).
- Relay: the fallback reads only `GEMINI_API_KEY` (relay commit b2d9b02, on Relay's master: Relay has no remote and no branch flow, and this is outside the review).
- Deleted `GEMINI_API_KEY_2` and `GEMINI_API_KEY_3` from the Windows user environment. `GEMINI_API_KEY` stays.
- Effect: the Gemini free-tier daily budget is now one key's worth, so expect more falls to the next model in each route. Already-running processes keep the old variables until they restart.

## Safety layer (step 1, merged as bd22809)
- Migration 0038: `auto_reply` on `niche_authors` and `x_searches`, set by default for the 14 AI and dev accounts and the 5 dev searches. Off for sama, OpenAI, AnthropicAI, Kalshi, WatcherGuru, Ledger, DiscussingFilm, xQc, xQc_dailyy, NakavtKO and the crypto search, which still give drafts. Also `reply_candidates.via_search`. No table drops.
- Modes Off, Draft and Auto per channel, Draft by default. The off switch wins over the mode. In Draft, replies wait for Send, with at most 5 waiting.
- Auto ceilings (asterick.toml): 2 an hour, 8 a day, 1 per author a day, a 20–40 minute random gap, sends 09:30–22:30 IST, reading 09:00–23:00, only add, take and question kinds (a reaction is draft-only), post age 30 min for auto and 120 for drafts. The UI can only tighten these.
- Kill switch `POST /api/autopilot/stop`. Auto falls back to Draft on low reach (3 of the last 5 under 5 views) or after 18 h without `/seen`.
- Dry run: `[autopilot] dry_run` plus `DryHands` at all four press sites, which writes a `dry_run` log row.
- Auto backup: the new binary runs VACUUM INTO and an integrity check before any pending migration, and refuses to migrate if that fails.
- Decisions the Sonnet agent made (I accept them): choosing Draft or Auto switches the channel on and Off switches it off; in Auto a post without the flag or a repeat author becomes a draft; a "ceiling" means no looser for every limit; new toml keys `per_day`, `per_author_per_day`, `auto_kinds`, `draft_max_age_minutes` and `auto_min_score`.

## Morning notes (must read)
- asterick.toml and the binary must move together: the old binary will not start on the new toml (`deny_unknown_fields`). The running server is the OLD binary, kept alive with both channels switched off. Because the main folder now has the feature branch checked out, restarting the OLD exe will fail. Use the new one (target-night\release\asterick.exe) or `git checkout main` first.
- Steps: docs/RUNBOOK.md, "Switching to the new build (13 Dec 2026)".

## Cuts (step 3, Sonnet, merged from xpr/cuts)
| Step | Commit | What went |
|---|---|---|
| 3a | 5b30e09 | `formats.rs`, `remix.rs`, `engine/home.rs`, `remix_breakdown.md`, `feed_loop`, the remix task and 2 routes |
| 3b | a943aec | Study step, reflection, `refresh_lessons`, the learner timer, routes `/api/learning/ledger` and `/api/learning/sync/settings`. `learn::run` stays behind Sync now |
| 3c | 6406c5f | `engine/reviewer.rs`, `store/reviewer.rs`, `autopilot/gate.rs`, `server/calibrate.rs`, `reviewer_pairs.md`, the reviewer routes, the Full gate. `interim_per_day` is the single posts pace |
| 3d | 818f4d4 | The news ingest and drafting loops, `[engine]` with its 18 sources, `/api/engine/next`, the feed, HN and X-list fetchers, the `feed-rs` crate |
| 3e | 8e9cc5a | `voice_check.rs`, its prompt and route, the 10-minute import loop. "Read the folder now" stays |

In total 15 files deleted, about 7,500 lines net removed, no table dropped, no migration.

Removed keys (their function is gone): `[ship_log] remix`, `remix_every_hours`, `home_feed`; `[autopilot.posts] per_day` (Full-gate pace); `[engine] draft_every_minutes`, `[[engine.sources]]`.
Added keys: `[ship_log] weekly_post`, `week_plan`, `encore` (all false; the code is kept).
Moved: draft expiry now runs in its own 10-minute `expiry_loop`.
Kept on purpose (keep list): ledger writer, `store/reflect.rs` (draft context and rule credit), `lessons.rs` helpers, `news.rs` items for "paste a link", `rank.rs` (chat tool, bench), all the judges.
Known: old queued tasks of the removed kinds fail with "nothing handles X tasks"; the setting rows `learning.auto` and `learning.every_minutes` are now unread.

## UI revamp (Fable, merged from xpr/ui as 064e409)
- Direction: kept Asterick's own tokens, with no Tailwind or shadcn. The noise was in what was shown, not in how the CSS was written (docs/design/ui-revamp-critique.md).
- The system: serif for titles and for words he will send, sans for controls, mono only for code and keys. Ink at three strengths. Green means on, amber means needs you, red means failed. The primary button is ink. A chip is a plain word, and a card exists only for a decision.
- Before and after on Today: green buttons 4 to 2, ticking clocks 5 to 0, chips 11 to 0, "How this was made" 5 to 0 until opened, picture descriptions folded.
- Libraries: recharts (MIT) is the only new dependency (the Posts views chart). Ideas and values only from horizonx (ink palette), kobra (sliding pill), affectUI (a row that opens), transitions.dev (timing), evilcharts (chart styling), boardui (stats and tables). Licence corrections: affectUI's Approval Card is Pro (ours is our own build), and transitions.dev has its own free-use licence.
- Decision: the story's plan stays folded behind the visible line "The plan: what changed, why a stranger cares, the one number". It's one click to open, and leaving it folded keeps the card calm; the owner can ask for it open by default.
- Known: the `seen` ping fires only while the page is visible, so a window left open keeps Auto alive past 18 h.
- Not verified: the phone app (it needs a paired session).

## Fable sign-off (the original planner reviewed the build, 53f9dbf)
Verdict: OK with changes. The cuts are fully OK; the safety layer, the defaults and the UI need changes; the tests are pending. It accepted every deviation the agents made.
Fixes ordered (Sonnet, worktree xpr/signoff):
1. The new UI could fall back to the old `/switch on` against the old server (press "post", 12 an hour). Now it refuses Auto without modes.
2. **Fable's own plan error:** a flagged search let Auto reply to anyone, even an account set to off like @sama, which is the keyword-search auto-reply pattern X's rules forbid. 0038 no longer flags any search, and an account's off flag always wins. Searches are drafts-only by default, with a warning beside their switches.
3. Quiet hours fully built: the search watch and Draft drafting obey the 09:00–23:00 window.
4. `seen` now comes from real input, not a timer on a visible tab.
5. The toml comment is fixed; the story plan opens by default while undecided.
6. Morning hand-over and rollback steps in docs/RUNBOOK.md.
Decision: all accepted. #2 overrides the earlier plan (5 searches on) because it's the safer reading of "niche-only targets" and of X's rules; the owner can still switch on a search himself.

## Model choices (rest of the night)
| Agent | Model | Why |
|---|---|---|
| Step 3: cuts (worktree C) | Sonnet | Multi-file Rust deletions with tests after each step |
| Backend mechanical tests | Haiku | Builds, counts, inventory diff |
| End-to-end tester | Sonnet | Running a test server, API and dry-run paths, screenshots |
| Plan sign-off | Fable (the original planner) | The owner asked whether its author agrees with the build |
| Sign-off fixes | Sonnet | Multi-file Rust and UI fixes |

## Fable's automation recommendation and the disagreement
- **Fable's objection (recorded; you win):** auto-send as the default. X's automation rules list scripting the website as grounds for suspension, and X removed 42,000 accounts in July 2026 for automated chatbot replies. Fable's evidence: 23 of the 30 autopilot replies went under @Kalshi, and 16 of 19 were "reaction" replies.
- **Its recommendation (built):**
  - modes per channel, Draft by default, with Auto available behind the ceilings above;
  - Auto's real advantage is speed (replies went out 12–14 minutes after the post);
  - Draft keeps most of the time saving, since tapping Send on 8 judged drafts takes minutes.
- **Unresolved:** none blocking. Fable still recommends starting on Draft for a few days before Auto. In its own words, the growth data so far shows nothing either way.

## Accounts created
None. No library site needed a sign-up, and no payments were made.

## Test results (real output in overnight-baseline.md, overnight-tests-backend.md and overnight-tests-e2e.md)
- **Baseline before any change:** clippy pass, core 496 / server 27 tests, UI tsc pass, comma vitest 211 tests.
- **Final:** `cargo clippy --workspace --all-targets -j 2 -- -D warnings` is clean, and `cargo test --workspace -j 2` gives `481 passed` (core) and `27 passed` (server), 0 failed. The core count fell from 496 because the cut code took its tests with it.
- **UI:** `npx tsc --noEmit` is clean and `vite build` is OK. Headless checks of 17 URLs found 0 console errors, and both old-path redirects work.
- **Migration 0038 on a copy of the live database:** v37 → v38, the auto-backup was written, and row counts are identical (autopilot_log 61, posts 1530, voice_corpus 44374…). 14 authors are on and 0 searches.
- **Autopilot API on the test server:** modes work; looser limits get a 422 (`replies per_day must be from 1 to 8, not 50`) and tighter ones a 200; Stop everything and the per-account and per-search switches work.
- **Dry runs:** Draft logs `approval` rows. Auto logs "would have replied". Posts logs one "would have scheduled for 10:00", with no second row on the next pass. 87 autopilot unit tests cover the stops (caps, quiet hours, per author, allow-list, reaction, @ramxcodes).
- **Gemini through Comma:** `{"ok":true,"result":{"text":"night test ok","model":"Neon","thinking":"low"}}`.
- **Old binary on the migrated database:** with the new toml it refuses cleanly (`unknown field weekly_post`). With the old toml it starts and the data stays intact (integrity ok).
- **Live state at the end:** 8790 shows replies off and posts off, `press = "schedule"`, and 0 sent or posted autopilot_log rows after id 61.
- **Removed settings keys:** `home_feed_state` and `remix_last_at` (3a), `learning.studied_at` (3b), `learning.every_minutes` (3b; the row is now unread).

## Skipped or unverified
- The phone app (it needs a paired session).
- A real send, schedule or post: forbidden overnight. Only dry runs and unit tests were done.
- Comma's X actions with the new binary. The test server pointed Comma at a closed port on purpose.
- The live server still runs the old binary and the old UI, by design, until you switch over.
- Old leftover worktree folders in C:\coding (asterick-comma, -extract, -fixes, -gemweb, -search, -xpages) are not deleted, because they may hold node_modules links into main. Delete them by hand if you like.
- Relay's single-key change is on Relay's master (b2d9b02). The running Relay picks it up on its next restart.

## Writing quality (13 Dec, after the night)
- Test (Sonnet, overnight-tests-writing.md): replies averaged 3.0 of 5, usable as drafts, not as Auto. 30% of the options shown had failed the judge; corpus lines were copied word for word; catchphrases appeared in 10 of 30 options; JSON parse failed in 3 of 8 calls; the plan chose "account intro" for an account with 142 posts.
- Fixed (Sonnet, merged from xpr/writing): judge-failed and noise options are dropped; options that repeat a corpus line (exact, or 8 words in a row) are rejected; one catchphrase per set; 2–3 options that differ in kind and length; tolerant JSON parsing; an account counts as introduced from 10 original posts.
- Decision: accepted both thresholds (10 posts, noise drops an option). They match the owner's rule that the account intro is for the first time only.
- Recommendation stands: replies on Draft, not Auto, until a retest scores higher.

## Component UI revamp (13 Dec, merged from xpr/ui2 as 119de54)
- Fable designed and built most components (5 parallel agents), then handed over a direction doc (docs/design/ui-direction.md) when the owner asked to save tokens; Opus finished the rest from it.
- Library code is now in ui/src/kit/: Arc, affectUI, EvilCharts and BoardUI (all MIT), transitions.dev (its own free licence), Kobra free pieces (personal use). Added tailwindcss and @tailwindcss/vite; removed cmdk.
- Checks: tsc clean, vite build OK, 17 routes load with no console errors (dark; Posts in light; Today with reduced motion).
- Behaviour changes: closed sidebar becomes a 56 px rail; toasts stack; "needs you" badge is solid amber; "Ask again" re-sends the question as a new message; Profile list fields accept commas.
- Not seen with real data (the fixture has none): pasted-link results, live posts, the sent-reply receipt, the stat changes and sparkline. Left open: loading hand-over and tooltip look, ContextPanel timings.
- Run `npm install` in ui/ before building.

## Fable work order, groups A and B (Opus, merged as 49e6c9a)
- A1: the runbook stops the server before backing up, rolls back without losing the day, and says to watch the first Send.
- B1: hype and machine tells stop a post at the gate. Larp is allowed: one playful word next to a real number passes. "just shipped", two hype words together, or hype with no number still stop the post.
- B2/B3: three false code-check rejections and a false claims_verified rejection are fixed. A 3–15 word gloss is accepted before or after the project name.
- B4/B5/B7: better facts (the biggest commits), voice reference cleanup, and the rest of the work order. B6: "crazy" is his catchphrase, not hype.
- A2 click test at HEAD (dry run, 12 rows): all pass. It found and fixed a real crash (f48cd65): Setup unmounted on every section change in current Chrome, because a scroll effect returned a promise as its cleanup. The dry-run Send gives "Dry run: nothing was sent"; 50 a day gets a 422; no live rows were written.
- Counts: 506 core + 27 server tests, clippy clean, tsc clean, vite build OK.
- Not done: group C (reply retest, waiting for Relay's quota), group D (the owner's decisions: the 8.5 bar, Kobra), a recount over all 54 lab versions, and B4 against a real ship-log run.
- Model bake-off (model-bakeoff.md): on build in public every model scored 4.1–5.2, so the planner's template is the bottleneck, not the model. For replies: Opus 6.15, Sonnet 6.0, Neon 5.92, Nemotron 5.48, gpt-oss 3.35. GLM on 8080 isn't responding.

## Pipeline quality fixes P1–P6 (Fable plan, Opus build, fast-forwarded to 677563a)
- P1: the planner picks one fact, one tension and one shape (story, number, hot take, question, larp) and writes no line of the post.
- P2: the writer shapes the post from a brief, under a shared larp rule.
- P3: his voice is taught as the moves he makes (a one-line "move" note per real line, 6 picked per post, blurts kept out), not as phrases to copy.
- P4: new fact lines for the planner (before/after, the problem, the day).
- P5: the reviewer, editor, claim check and second reader follow his rules and don't read a pose as an invented fact.
- P6: replies route Sonnet → Gemini web Neon (thinking high) → Nemotron, with gpt-oss near the end and a `reply_claude_per_day = 25` budget.
- Counts: 528 core + 27 server tests, clippy clean, UI tsc and build OK.
- P7 retest: ready, not yet run. After Relay's daily reset (05:30 IST), from C:\coding\asterick with Relay running: `python docs/design/retest/p7.py`. To pass, hook, voice and worth must each be ≥ 6.0 and 3 of 5 stories must have a postable version. It reports pass counts at 8.5, 7.5 and 7.0 so the owner can pick the bar. Run replies after the stories, or set `reply_claude_per_day = 0` during the retest.
- Left for the owner: the 8.5 bar; Vider's "may post"; Hydrogen for project posts (waits until after the retest).
