# Overnight report: X pipeline review (2026-12-12/13)

Work in progress. This file is the log of decisions as they are made.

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
- asterick.toml and the binary must move together: the old binary will not start on the new toml (`deny_unknown_fields`). The running server is the OLD binary, kept alive with both channels switched off.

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
