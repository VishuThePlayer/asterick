# X pipeline review: is it over-engineered, and what should it be? (Fable, 2026-12-12)

Advisor review. Nothing was built, changed, posted or committed. No browser action was taken.

Read for this: `docs/design/README.md`, `review-2026-12-12.md`, `audit.md`, `x-manager-advice-fable.md`, `posting-like-ramxcodes.md`, `todo-viral-playbook.md`, `todo-x-growth-voice.md`, `reply-pipeline-v2.md`, `trend-engine.md` (summary and sections 4, 5, 9), `x-pages.md` (sections 1 to 4, 6, 8 to 10), `ui-spec.md`, `ui-cleanup.md`, `backlog.md`, `learner-v3.md`, `gemini-pipeline.md` (summary), `research-grok-premium.md`, `docs/RUNBOOK.md`, `asterick.toml`. Then the code in `crates/core`, `crates/server`, `ui/src`, `comma/lib`, and the live database `data/asterick.sqlite` opened read-only at about 17:41 UTC (23:11 IST). Web research was done the same evening; links are in Part C.

Contents, mapped to what was asked:

| Asked for | Where |
|---|---|
| (a) The current pipeline as it really exists | Part A |
| (b) Every UI tab and page today | Part B |
| (e) Research findings with links | Part C |
| (d) Answers to questions 1 to 5 | Part D |
| (c) The tabs it should have, and which to cut | Part E |
| (f) A small, prioritised action plan | Part F |
| What I am unsure of | Part G |

---

## The short version

1. **Yes, it is over-engineered, and badly.** The project is three days old (first commit 2026-12-10, 179 commits, 110 of them today). In that time it grew to about 66,600 lines of Rust, 12,100 lines of UI, 10,100 lines of extension, a 10,900-line Node job engine, 48 database tables, 37 migrations, 22 prompt files, 10 model routes over 5 providers and 10 models, about 13 background loops, and 4 programs plus Chrome that must all be running. The docs and README alone are about 106,000 words.
2. **What that machine produced in its one real day of running:** 26 unattended replies (4,367 views in total, 9 likes, 1 reply back, 19 of the 26 under @Kalshi, a prediction-market account), and zero original posts sent by autopilot on its own. The 6 measured originals that Asterick wrote have a median of 24.5 views. His own have a median of 107. The reviewer that is supposed to choose posts was measured four times today and scored 19 of 34, 23 of 47, 18 of 42 and 24 of 45: a coin flip.
3. **The engineering went into the wrong half of the problem.** Almost all of the code is filters, judges, routing and learning loops around a writer that has nothing to say. A judge can stop a bad reply. It cannot make a good one. What grows a small developer account is his own work shown with proof, and real conversations with people in his niche. Neither of those is a judging problem.
4. **The unattended reply channel is a real risk to the account.** In 2026 X restricted automated replies through its API (February), began suspending accounts that automate replies with AI (May), and removed 42,000 accounts "automating replies using chatbots" in one sweep (July). X's automation rules list "non-API-based forms of automation, such as scripting the X website" as grounds for permanent suspension. An account with about 36 followers sending model-written one-liners under a politics-and-markets account, up to 12 an hour for 16 hours a day, is the pattern being removed.
5. **Recommended mode: hybrid, assistant-first.** Asterick does everything mechanical on its own: reads, finds targets, collects his commits and screenshots, drafts, schedules what he approved, measures. He gives direction in a short chat-like box and approves or edits each thing that goes out under his name. Originals go out through X's own Schedule post after his approval. Replies are sent by him, one tap each, in two short sessions a day.
6. **Simpler, not smarter.** Delete the news-drafting engine, the pairwise reviewer, the learning loop, the remix and format library, the search watch, the voice corpus imports and the provider zoo. Keep the parts that are his real edge: Comma, the ship log (facts from commits and screenshots), the plan-then-versions project writer with Retry, and the measurement of outcomes.
7. **The honest position on earning.** X's payout program now needs Premium, 500 verified followers and 500,000 Home timeline impressions from verified users in 90 days. He has about 8 verified followers. That is months away at best, and replies do not count toward it. The realistic near-term payoff of this account is a credible public record of what he builds, which is worth more to a job hunt than payouts.

---

## Part A. The current X pipeline, end to end, as it exists in code

### A.1 The programs

| Program | What it is | Port | Why the X pipeline needs it |
|---|---|---|---|
| Asterick server | Rust, `crates/server` on `crates/core` | 8790 | Everything below |
| Job engine | Node, `jobs/apps/api` | 8787 | It hosts the bridge to Comma (`/v1/comma/call`), so **X cannot be read or posted to unless the job engine runs**. It also starts GLM. |
| Relay | Rust, separate repo `C:\coding\relay` | 8799 | Claude (Sonnet, Haiku) through his plan. Project posts are written only here. |
| GLM | llama.cpp with `glm-4.7-flash`, 16K window | 8080 | Chat, and the last fallback on every route |
| Chrome with Comma | His extension, `comma/` | n/a | Reads X in his logged-in session, fills the composer, presses Reply, Post or Schedule under a grant |

That is four servers and a browser for one person's X account.

### A.2 The picture

```mermaid
flowchart TD
  subgraph Sources
    RSS[13 RSS feeds + Hacker News]
    XN[4 X accounts read as news]
    WA[23 watched accounts, every 20 min]
    SR[6 saved X searches, every 20 min]
    HF[Home timeline, about every 10 min]
    GH[GitHub + local git, 35 projects]
    OWN[His own profile, every 6 h + verify reads]
    IMP[WhatsApp / LinkedIn / DM exports]
  end

  RSS --> NEWS[news_items / stories]
  XN --> NEWS
  WA --> CAND[reply_candidates]
  SR --> CAND
  HF --> FMT[format library / remix_formats]
  GH --> SHIP[ship log: pick, collect, shots]
  OWN --> OUT[post_outcomes]
  IMP --> VC[voice_corpus 44,374 lines]

  NEWS --> NP[News pipeline: writer, code checks, editor rubric, rounds, claim check, revise]
  SHIP --> PP[Project pipeline: plan, 2-3 versions, checks, marks, pictures, strict editor]
  FMT --> RMX[Remix: breakdown, rebuild]
  RMX --> NP
  NP --> DR[drafts]
  PP --> DR

  CAND --> RP[Reply pipeline: worth?, read thread, vision, search, writer x4, code checks, judge, 17 checks, voice pass]
  RP --> RAP[Replies autopilot: pacing, send]
  DR --> PAP[Posts autopilot: rest, cheap checks, source re-read, claims, second reader, reviewer gate]

  RAP --> COMMA[Comma x_compose with grant]
  PAP --> COMMA
  COMMA --> X[(X)]
  X --> VER[checker: find it on his profile]
  VER --> OUT

  OUT --> LRN[Learner: lessons, study, reflect, voice profile, reviewer calibration]
  VC --> LRN
  LRN --> RULES[rules, voice_profiles, examples]
  RULES --> NP
  RULES --> PP
  RULES --> RP
```

### A.3 Reading X: the Comma layer

- **Path.** `core/bridge.rs` sends HTTP to the job engine (`jobs/apps/api/src/app.ts`, `/v1/comma/call`), which forwards over `bridge.ts` to the extension (`comma/lib/tools.ts`).
- **Tools the X pipeline uses.** `x_read_timeline` (a profile, a thread, the home timeline; a tab-free HTML read where possible, `x-html.ts`), `x_search` (X's own web search endpoint, undocumented, `x-search.ts`), `x_compose` (`x-compose.ts`, `x-compose-rules.ts`), `web_search`, `read_article`, `screenshot`, and `gemini_web` (drives his Gemini Pro tab; built in Comma and Relay but **not called from the Rust pipeline yet**: `gemini-pipeline.md` is design only, and I found no reference to it in `crates/`).
- **Grants.** `x_compose` never touches a send control unless `grantFor` allows it: `schedule` (only 60 or more minutes ahead, on a 15-minute mark), `reply` (only under a known post id), `post` (only the caller `asterick-auto` with `press: "post"`). This is well designed and should be kept.
- **Input.** Comma v2 sends trusted clicks and keys through the Chrome debugger (`cdp.ts`).
- **Budget.** Every read is logged in `x_reads` with a purpose and counted against daily ceilings (`store/reads.rs`). In the last 24 hours there were **882 reads**: 479 for reply targets, 150 for verifying sent posts, 125 for news, 61 for his own profile, 39 thread reads, 22 searches (8 failed), 4 home feed.
- **Config mismatch to know about.** `asterick.toml` has `[autopilot.posts] press = "post"`: Comma presses Post at once. The decision you described to me is "schedule through X's own Schedule post". With `press = "post"` the one-hour undo on X's scheduled list is gone.

### A.4 The reply pipeline (the most-used path)

Files: `server/scheduler.rs` (`reply_loop`, `search_loop`), `engine/authors.rs`, `engine/search.rs`, `xai.rs`, `autopilot/replies.rs` (1,754 lines), `autopilot/mod.rs` (1,665), `engine/reply.rs` (1,210), `engine/verify.rs`, `engine/seen.rs`, `engine/substance.rs`, `engine/his_voice.rs`, `engine/checks.rs`, prompts `worth.md`, `reply.md`, `verify_replies.md`, `voice_pass.md`.

1. **Find.** `reply_loop` ticks every 60 s and reads the watched account whose turn it is (each about every 20 minutes, 00:00 to 23:59). `search_loop` runs one saved search a minute in turn (each every 20 minutes); on two web failures it falls back to xAI's paid X Search (`xai.rs`). The home feed reader also contributes. Posts become `reply_candidates`.
2. **Tick.** `server/autopilot.rs` calls `replies::tick` every 30 s. It checks the channel is on and not paused, then the pace (`per_hour = 12`, gaps of 3 to 7 minutes, window 08:00 to 24:00 IST).
3. **Pick.** `pick` scores targets by `target_score` (views per minute, fewer replies, a soft per-author penalty), needs `min_views = 1000` or `min_followers = 5000`, and a post under 30 minutes old. Several posts are worked in parallel (`[providers] parallel = 3`).
4. **Worth it?** One model call on the `check` route (`verify::worth_replying`, `worth.md`). Skip is the default.
5. **Gather.** `reply::gather_candidate`: a thread read through Comma, picture and video-frame descriptions on the `vision` route (cached in `image_notes`), and a web search when the post names something.
6. **Write.** One call on the `reply` route for four options: reaction, add, take, question. The prompt carries his real reply lines, a voice card, learned rules, the last 20 openers to avoid.
7. **Code checks** (`reply::code_checks`): typography, copied wording (6-word overlap against stored posts), style rules, names not in the post, the never-mention list.
8. **Judge.** One call on the `check` route by a model that is not the writer's (`verify::judge_replies`, `verify_replies.md`): typed claims against the source, fits, noise, sensible, understood, grounded, and whether the post is one to stay away from.
9. **Judge strength.** `weak_judge` skips the post if the judge that actually answered was a "lite", Haiku or GLM model, or weaker than the writer.
10. **Seventeen named checks** in `reply_checks` (`autopilot/mod.rs`): `in_time`, `understood`, `not_sensitive`, `judge_fits`, `forced_niche`, `in_niche`, `adds_something`, `clean`, `varied_opener`, `not_a_copy`, `one_per_thread`, `numbers_in_source`, `judge_noise`, `says_something`, `judge_sensible`, `judge_understood`, `judge_grounded`. Plus `target`, `worth`, `judge_strength`, `options` before them.
11. **Voice pass.** If the passing option does not score as "his voice" (`his_voice::fit`), another model call rewrites it (`verify::in_his_voice`), and the checks run again on the rewrite.
12. **Round 2.** If everything failed for a fixable reason, the writer gets the rejections as feedback and steps 6 to 11 repeat once (`ROUNDS = 2`).
13. **Send.** `send_best` takes the reply under the freshest post; the others wait in memory (`Ready`). Comma opens the composer, types, and presses Reply under the `reply` grant. A row goes to `autopilot_log`, steps to `work_steps`, calls to `provider_calls`.
14. **Verify and measure.** `xlab/checker.rs` looks for the reply on his profile; `store/outcomes.rs` records views at 2 h and 24 h and the share of the parent's views.

So one reply costs 3 to 8 model calls, one to three X reads, and about 25 checks, some of them run twice.

**What it sent** (live database, newest first, views as last read):

| Under | Reply | Views |
|---|---|---|
| @Kalshi | Another 575,000 people just got added to the list | 1 |
| @ramxcodes | Hyderabad airport baggage claim is always so chaotic | 4 |
| @Kalshi | 80 government sites in just hours is absolutely terrifying | 122 |
| @WatcherGuru | Post quantum upgrade is exactly what Bitcoin needs now | 39 |
| @WatcherGuru | Satoshi leaving really made Bitcoin what it is today | 71 |
| @ivanfioravanti | 4.5x less Frontier output is actually insane | 52 |
| @Kalshi | Regulatory capture speed run happening right now | 263 |
| @Ledger | Wow, that's a serious wake-up call | 404 |
| @Kalshi | if the NHS were truly the worst, what metric would you say proves it over, say, Italy or Spain? | 101 |

Totals for the 26 autopilot replies: median 81.5 views, 4,367 views in all, 9 likes, 1 reply received, median 0.45% of the parent's views, 4 under 5 views. 19 of 26 are under @Kalshi. Two went to @ramxcodes before he was put on the never-reply list. The newest "sense" checks (`says_something`, `judge_understood`, `judge_sensible`) were merged at 22:54 IST and the binary rebuilt at 23:00, so they have almost no outcomes yet.

### A.5 The news-originals pipeline

Files: `server/scheduler.rs` (`ingest_loop`, `engine_loop`), `engine/news.rs`, `rank.rs`, `material.rs`, `dedupe.rs`, `engine/pipeline.rs` (1,581 lines), `write.rs`, `review.rs`, `checks.rs`, `verify.rs`, `media.rs`, `mix.rs`, prompts `writer.md` (8.4 KB), `editor.md`, `revise.md`, `verify.md`, `media.md`.

1. **Ingest.** 13 RSS feeds, Hacker News and 4 X accounts, each on its own timer, into `news_items`, grouped into `stories` (612 so far).
2. **Draft timer.** `engine_loop` queues `engine.next` every 15 minutes unless 6 drafts already wait.
3. **Material.** `material::gather` fetches the article. No article, no draft.
4. **Context.** Learned rules, format-library lines, voice lines, examples, skill playbooks (`skills/post-craft-2026` and others) are put into the prompt and stored in `draft_context`.
5. **Rounds.** Writer (route `post`), code checks, then the editor's rubric (`review.rs`: marks out of ten). Up to `ROUNDS` rounds with feedback if nothing reaches `MIN_SCORE`.
6. **Keep.** `keep_ranked` keeps the best two, runs a claim check against the source (`claims_hold`), a copy check, and one revision (`improve`, `revise_once`). A media suggestion (GIF query) may be attached. Each draft is tagged with a content-mix bucket.
7. **Store.** Drafts are `proposed` and show on Suggestions.

Live numbers: 596 model calls on the `post` route in about 20 hours (56% of all 1,068 calls; 211 of them failed), 99 drafts, 61 rejected by him, 9 posted (all by his click), 28 waiting. The posted ones are things like "anyone tested Gemini Transcribe Live 1 yet? 2.6% error rate on live streaming sounds crazy".

### A.6 The project (build-in-public) pipeline

Files: `github.rs`, `projects.rs`, `shiplog/collect.rs`, `pick.rs`, `make.rs`, `shots.rs`, `capture.rs`, `proof.rs`, `guard.rs`, `playbook.rs`, `timing.rs`, `engine/project.rs` (869), `engine/pipeline/project.rs` (1,824), `engine/editor.rs`, `server/shiplog.rs`, `server/bip.rs`, prompts `project_plan.md`, `project_writer.md`, `editor_rules.md`, route `shiplog` (Claude Sonnet, then Haiku).

1. **Collect.** GitHub sync every 3 hours through the `gh` CLI (35 projects listed), local git logs every 30 minutes, numbers from commit messages and design notes, screenshots of the running app with headless Chrome (`shots.rs`), Vider renders.
2. **Pick.** From 18:00 IST the day's story is picked: a concrete thing with a number or a visible result, or no story (`pick.rs`).
3. **Plan.** One Claude call writes a plan: what changed, why a stranger cares, the one number, which picture, an angle per version.
4. **Versions.** Two or three different versions; `check_one` throws out machine-sounding or reworded ones; each is marked on the rubric (`mark`); pictures are chosen (`picture_step`).
5. **Strict editor.** `edited_pick` picks one with edits or turns all down. The bar for project posts is 8.5.
6. **Choose, retry.** Every version is stored (`story_versions`) so he can pick another; Retry with a reason replans and rewrites (`story_retries`); intro modes for a project's first post.
7. **Also made on timers:** a Monday "what I built" thread, a Sunday week plan of up to 7 angles, a monthly encore (`shiplog/make.rs`).

Status in the live data: `made_stories` has 2 rows; `story_plans`, `story_versions`, `story_verdicts` and `story_retries` have 0 rows. The versions and retry features were merged at 22:49 IST today, so **this path is built but has not yet produced a stored version in the database I read**. It is the newest and least proven part, and it is the part I think matters most.

### A.7 Remix, format library, home feed

`engine/home.rs` reads his home timeline about every 10 minutes for "outliers" (5 times an author's median). `shiplog/formats.rs` keeps a format library. `shiplog/remix.rs` breaks an outlier down with a vision model (`remix_breakdown.md`) and rebuilds it around his work, every 6 hours, for Suggestions only. Live data: 4 home reads, 1 row in `remix_formats`, 1 remix task done.

### A.8 The posts autopilot

Files: `autopilot/posts.rs` (1,491), `autopilot/gate.rs`, `autopilot/mod.rs`, prompt `autopilot_post.md`.

1. Every 5 minutes: is the channel on, is there a free slot (window 09:00 to 23:00 IST, 3 h gap; project posts have their own count of 2 a day, 4 h apart).
2. Cheap checks on every waiting draft: `house_rules`, `duplicate`, `one_per_story`, `rested` (30 minutes old and not held), `fresh`.
3. Order: the content-mix bucket furthest under its share, then newest story.
4. Gate mode. **Interim** (now): pass/fail checks and the second reader, 1 a day. **Full** (when the reviewer is trusted): the pairwise reviewer chooses among passing drafts, 2 a day.
5. Model checks for the best few: the source is read again, every claim checked (`claims_verified`), and a second reader on the `check` route answers three questions (`reader_supported`, `reader_mute`, `reader_embarrass`).
6. Comma presses Post (or Schedule, by config). A failed press pauses the channel.

Live data: every row on the posts channel in `autopilot_log` has `actor = 'you'` (2 posted, 2 never turned up, 1 failed press). **Autopilot has not posted one original by itself.** 1,491 lines guard a door nothing has walked through.

### A.9 Verification and outcomes

`xlab/checker.rs` and `xlab/verify.rs` find a sent post on his profile (`post_attempts`: 62 rows). `store/outcomes.rs` (1,209 lines) labels each post on his account as written by `him`, `edited` or `asterick`, whether autopilot sent it, views at 2 h and 24 h, reach against the parent, and a percentile among his own posts. `store/analytics.rs` and `store/report.rs` serve the numbers pages. This part is sound and worth keeping. (The earlier review found three definitions of "views at 2 h" and a wrong autopilot flag; migration `0032_view_windows.sql` suggests the windows were fixed. I did not re-check each one.)

### A.10 The learner

Files: `engine/learn.rs`, `reflect.rs`, `reviewer.rs` (884), `voice.rs`, `voice_check.rs`, `guidance.rs`, `profile.rs`, `corpus.rs`, `imports.rs`, `whatsapp.rs`, `store/lessons.rs` (802), `reflect.rs`, `learning.rs`, `study.rs`, `reviewer.rs`, `voice.rs`, `corpus.rs`, `ledger.rs`, `server/learning_sync.rs` (518), `learning.rs`, `calibrate.rs`, `voice.rs`, prompts `reflect.md`, `study.md`, `reviewer_pairs.md`, `voice_lines.md`, `voice_check.md`, `profile.md`.

- **Reflect:** one model call per decision he makes on a draft, which may propose a rule.
- **Lessons from numbers:** code compares features of his posts ("keep originals to 80 characters or fewer").
- **Study step:** a model compares pairs of posts where the better one is known.
- **Curator:** promotes, retires and merges rules (`rules` has helpful, harmful, merged_into, pinned, scope columns).
- **Voice:** a profile built from his posts (`voice_profiles`, 2 rows), plus a corpus of **44,374 lines** imported from chat exports (`voice_corpus`), plus a voice check where a judge tries to tell his line from a draft (`voice_checks`: 0 rows).
- **Reviewer:** pairwise, asked twice with the texts swapped, measured against pairs with a known answer, trusted at 70%.
- **Schedule:** a learning sync every 30 or 60 minutes (46 syncs so far).

Live numbers: 34 rules (17 active, 17 archived, after one day), 4 reviewer measurements at 56%, 49%, 43% and 53%.

### A.11 Models and routing

`core/providers/router.rs` (1,974 lines), `config.rs`, `keys.rs`, `day.rs`, `guard.rs`, `gemini.rs`, `openrouter.rs`, `relay.rs`, `model/gate.rs`, `model/openai.rs`.

| Route | Order in `asterick.toml` |
|---|---|
| `post`, `learn` | Gemini 3.5 Flash, 3.5 Flash-Lite, OpenRouter Nemotron (free), Groq gpt-oss-120b, Claude Sonnet (Relay), GLM |
| `shiplog` | Claude Sonnet, Claude Haiku |
| `reply`, `quote` | Gemini 3.5 Flash, 3.1 Flash-Lite, 3.5 Flash-Lite, Groq, OpenRouter, GLM |
| `check` | Gemini 3.5 Flash, OpenRouter, Groq, Claude Sonnet, Claude Haiku, GLM |
| `judge` | Gemini 3.1 Flash-Lite, Groq, OpenRouter, Claude Haiku |
| `vision` | four Gemini models, OpenRouter vision |
| `study` | Gemini 3.5 Flash, OpenRouter, Claude Sonnet, GLM |
| `chat` | GLM only (privacy rule) |

Three Gemini keys, per-key limits and a per-key ledger, a privacy guard that strips his profile from cloud requests, a GPU gate for GLM. Live: Gemini 3.5 Flash answered 37 of 87 calls; GLM answered 142 of 229; Claude Sonnet 135 of 206. A lot of the judge-strength code exists because the route falls through to a weaker model when a free quota runs out.

### A.12 Storage and jobs

One SQLite file, 48 tables. The ones that matter: `posts` (1,062), `metric_snapshots` (5,685), `post_outcomes` (137), `reply_candidates` (161), `drafts` (99), `autopilot_log` (57), `work_steps` (701), `provider_calls` (1,068), `x_reads` (882), `tasks` (225), `rules` (34), `voice_corpus` (44,374), `projects` (35), `project_commits` (237).

Durable task queue (`tasks/mod.rs`, `tasks/handlers.rs`), 17 task kinds: `reply.suggest`, `reply.suggest_url`, `reply.quote`, `reply.compose`, `reply.send`, `engine.story`, `engine.quote`, `engine.next`, `engine.episode`, `engine.made`, `engine.remix`, `engine.version`, `engine.retry`, `x.refresh_own`, `x.describe`, `draft.publish`, `draft.press`, plus learning tasks.

Background loops touching X: news ingest, engine (drafting), own posts, post checker (5 s), reply reading, search watch, autopilot (30 s), ship log (5 min), home feed (1 min tick), projects (30 min), GitHub (3 h), voice import (10 min), learning sync. Thirteen.

### A.13 Designed but not built, or built and idle

| Thing | State |
|---|---|
| Gemini web in the post pipeline (`gemini-pipeline.md`) | Comma and Relay parts exist; nothing in `crates/` calls it |
| Trend z-scores, embeddings, automatic playbook rules (`trend-engine.md`) | Deferred in the doc, not built |
| "What is happening now" card, mutuals list, first-hour reply follow-up (`x-manager-advice-fable.md`) | `LivePosts` shows his posts in their first hour; the rest is not built |
| Reviewer choosing posts (Full gate) | Built; never trusted (about 50% accuracy) |
| Posts autopilot | Built; has never posted by itself |
| Voice check | Built; 0 rows |
| Project versions and Retry | Built today; 0 rows in the live database |
| Remix | Built; 1 format row |
| Knowledge base | Parked; `server/knowledge.rs` exists |

---

## Part B. Every UI page that exists today

From `ui/src/App.tsx`, `x/XLayout.tsx`, `shell/Sidebar.tsx`, `shell/places.ts`. Described from source; I did not open the app.

### B.1 App shell

| Place | Path | What it does |
|---|---|---|
| New chat / chat | `/`, `/c/:id` | General chat with the local GLM model and tools |
| Skills | `/skills` | Lists the skill files the writers read |
| Projects | `/projects` | His repos, "now building", add a project |
| X Manager | `/x/...` | Five tabs, below |
| Job Manager | `/jobs/...` | Queue, Jobs, Tracker, Runs, Profile (a separate product) |
| Settings | `/settings` | Models, providers and keys ledger, system gauges, phone access |
| Phone app and pairing | tunnel | A cut-down app for his phone |
| Screenshot page | `/shot/:name` | A page headless Chrome captures for ship-log pictures |
| Comma side panel | in Chrome | Connection, callers, needs-you, this site |

Sidebar footer: status dots for Model, Bridge and Job engine. Command palette (Ctrl+K). Note: `shell/places.ts` lists four X tabs and leaves out Build in public, so the palette cannot jump to it.

### B.2 X Manager tabs

**1. Suggestions (`/x`)**: `Suggestions.tsx`, `ReplyItem.tsx`, `DraftItem.tsx`, `OnX.tsx`, `LivePosts.tsx`, `NewsRow.tsx`.
- "Your live posts": his own posts in their first hour.
- "On X" strip: posts being checked, or needing "is this yours?".
- Reply targets: the target drawn as an X card, the options autopilot wrote, Send now, Edit, Write again, Draft a quote, Dismiss with a reason, "How this was made" (the step timeline).
- His drafts grouped by story: Hold, Edit, Schedule now, Open in X, Dismiss, other versions, the timeline.
- Paste a link: suggests replies for any post, with "Reply on X" links.
- Stories fold: the news it can draft from, and "Draft next story".

**2. Build in public (`/x/build-in-public`)**: `BuildInPublic.tsx`, `bip/StoryCard.tsx` (571 lines), `bip/Projects.tsx`, `bip/History.tsx`.
- A bar: autopilot posts on or off, next slot, daily cap, rest time.
- Today: the day's story with its plan ("the thinking before writing"), two or three versions side by side with verdict chips and marks, choose, edit, rewrite a version, Retry the whole story with a reason, pictures, keyboard shortcuts.
- "What could be posted today": each project's changes, number and picture, and whether it was picked or cut.
- Projects: a "may post" switch per repo; Sync GitHub now.
- History: past stories and what went out with views.

**3. Automation (`/x/automation`)**: `Automation.tsx`, `StepTimeline.tsx`, `XPostCard.tsx`.
- Two switches, Replies and Posts, with limits, pause reason and Resume.
- Chips: how often X is read, fresh posts found per hour by source, share of autopilot replies under 5 views after an hour, home feed state.
- The feed: every autopilot decision (All, Sent, Skipped, Needs a look) with the target card, his reply card and the full timeline of read, vision, writer, checks, second reader, action and outcome, with the model that served each step.
- Scheduled posts: Cancel on X, I deleted it.

**4. Your posts (`/x/posts`)**: `YourPosts.tsx`, `Analytics.tsx` (276), `ShipLogPanel.tsx`, `FormatsPanel.tsx`.
- Analytics: impressions for 7 and 28 days against the previous period, engagement rate, median reach, medians by kind, daily bars, a weekday-by-hour heat map, top posts, follows gained.
- "From your own work": the ship log panel.
- The table of every post on his account: who wrote it (you, you edited, Asterick, autopilot), standing among his own, a detail panel.

**5. Setup (`/x/setup`)**: `Setup.tsx` (582), `VoiceCorpus.tsx`, `RuleRow.tsx`, three segments.
- *What it learned:* "Your posts against Asterick's", the reviewer's score, rules by kind (Replies, Quotes, Posts, Every draft), Noticed, the change ledger, Add a rule, the learning sync bar.
- *Your voice:* tone profiles, the import sources (X, DMs, LinkedIn, WhatsApp) with switches, upload, per-line delete, the "can a judge tell your lines from its drafts" test.
- *Accounts:* the reading switch and cadence, watched accounts with pin and remove, suggested accounts, the never-reply list, saved searches with pause and remove.

A status line sits under the tabs on every page (`StatusLine.tsx`).

---

## Part C. Research: what grows an account on X in 2025 and 2026

Each claim is marked **[code]** (I read it in X's published source today), **[official]** (X's own pages or staff, sometimes through press coverage), **[study]** (a data study, observational), or **[folklore]** (practitioner advice, self-reported, often from someone selling a tool).

### C.1 X's published ranking code

Source: [github.com/xai-org/x-algorithm](https://github.com/xai-org/x-algorithm), file [`home-mixer/params/param.rs`](https://raw.githubusercontent.com/xai-org/x-algorithm/main/home-mixer/params/param.rs), the [README](https://raw.githubusercontent.com/xai-org/x-algorithm/main/README.md) and [`docs/BIDIRECTIONAL_BOOST_CHANGE.md`](https://raw.githubusercontent.com/xai-org/x-algorithm/main/docs/BIDIRECTIONAL_BOOST_CHANGE.md), read on 2026-12-12.

How it works **[code]**: a Grok-derived transformer ("Phoenix") predicts, for each viewer and post, the probability of each action. The score is the sum of weight times predicted probability. Then three adjustments: author diversity (each further post by the same author in one feed is multiplied down), an out-of-network discount, and a new-author boost.

Weights as written in `param.rs` today **[code]**:

| Predicted action | Weight |
|---|---|
| Share via copy link | 20.0 |
| Reply | 5.0 |
| Reply, when viewer and author follow each other, **original posts only** | 5.0 + 15.0 |
| Quote | 5.0 |
| Share via DM | 5.0 |
| Follow the author from the post | 4.0 |
| Share (generic) | 2.118 |
| Repost | 1.0 |
| Like | 0.708 |
| Time spent after clicking in (continuous) | 0.385 |
| Click on the post | 0.274 |
| Open a link | 0.2 |
| Dwell, photo expand | 0.05 each |
| Profile click, video open, video quality view | 0.0 |
| Not dwelled | -0.02 |
| Block author | -31.2 |
| Not interested | -55.72 |
| Mute author | -58.8 |
| Report | -234.0 |

Other facts from the code **[code]**:
- **Out-of-network replies are removed from For You.** `OONRetweetReplyFilter` drops "reposts and replies from accounts the viewer does not follow". So a reply from a 36-follower account is seen only by people who open that thread. It never travels.
- **Cold-start boost for originals.** Constants: follower cap 50,000, impression threshold 200, maximum post age 7,200 seconds, target slots 15 to 16. A small account's original post gets a short lift in its first two hours while it has under 200 impressions.
- **Mutual-follow boost.** The reply weight gets +15 (it was +20 from 13 to 24 July 2026) for **original posts by an author the viewer mutually follows**. Replies and reposts are excluded. So mutuals see his originals more, and that is the only place in the code that pays for relationships.
- **Age.** Posts older than 48 hours are dropped.
- **No bookmark weight** appears in the file. **No link penalty** and **no Premium multiplier** are described in the README.

Caveats **[code]**: these are parameters with feature-switch names, so production can override them. The model that produces the probabilities is not published in full. The README itself (14 August 2026 note) warns against reading the weights as exchange rates such as "1 report cancels 468 likes", because they multiply probabilities, not counts. The earlier docs here cite labels `PROMOTES_REPLIES` and `NEGATIVE_SENTIMENT`; I did not find them in the README and could not confirm them.

What this means in plain words: the feed rewards posts that people **reply to, quote, send to someone, or follow from**, and punishes posts that make people mute or report. Likes count for very little: the weight on a predicted copy-link share is 28 times the weight on a predicted like.

### C.2 The 2023 weights everyone still quotes

Twitter's 2023 release listed: like 0.5, repost 1.0, reply 13.5, reply that the author engages with 75, negative feedback -74, report -369 ([Knight Institute analysis](https://knightcolumbia.org/blog/twitter-showed-us-its-algorithm-what-does-it-tell-us), [Social Media Today](https://www.socialmediatoday.com/news/x-formerly-twitter-open-source-algorithm-ranking-factors/759702/)). **Well-sourced for April 2023, superseded now.** The 2026 headline "one author reply equals 150 likes" ([TechTimes, May 2026](https://www.techtimes.com/articles/316791/20260518/xais-may-15-update-makes-xs-phoenix-ranking-engine-fully-runnable-one-reply-outweighs-150-likes.htm)) is those 2023 numbers reused; the same article says xAI "has not confirmed they still apply". Treat "150 likes" as **[folklore]**. The direction is still right: conversation counts far more than likes.

### C.3 Automated replies and account risk

- **Automation rules [official].** X's [Automation rules](https://help.x.com/en/rules-and-policies/x-automation) page (I could not open it directly, it returned 403; the wording below is from a search summary of the page, dated April 2026): automated replies "based on keyword searches alone" are not permitted, and prohibited activity includes "non-API-based forms of automation, such as scripting the X website", which "may result in the permanent suspension of your account".
- **February 2026 [official, via press].** X blocked API replies unless the original author mentioned or quoted the replying account, on self-serve API tiers, citing LLM reply spam ([roboin.io](https://roboin.io/article/en/2026/02/24/x-limits-api-based-automated-replies-to-combat-engagement-farming/), [PiunikaWeb](https://piunikaweb.com/2026/02/24/x-api-blocks-automated-spam-replies/)).
- **May 2026 [press].** X began suspending accounts that automate replies with AI agents; proofreading with AI is fine, autonomous agents passing as people are not ([PiunikaWeb](https://piunikaweb.com/2026/05/28/x-suspend-accounts-ai-replies/)). No direct quote in the article.
- **July 2026 [official, quoted].** Nikita Bier, then head of product: "We found 42,000 accounts automating replies using chatbots and have removed them from the platform." His stated concern was AI engaging "without a human in the loop". The accounts were growing audiences, not pushing politics ([Search Engine Journal](https://www.searchenginejournal.com/x-live-tweets-its-fight-against-chatbot-spam-in-real-time/)).
- **September 2026 [press].** X hides replies its systems flag as probable AI spam; Paul Graham reported 34 of 59 replies to one of his posts hidden. Real users get caught, and X has published no false-positive rate ([TechWeez](https://techweez.com/2026/09/03/x-ai-generated-bot-replies/), [Digg summary](https://digg.com/ai/p8ucc9sh)).

Reading: this is the best-sourced finding in this review. X is not hunting "AI help". It is hunting unattended, model-written replies from accounts trying to grow. That is what `[autopilot.replies]` is.

### C.4 Premium

- **[study]** Buffer, 18.8 million posts from 71,000 accounts, August 2024 to August 2025: median impressions per post under 100 for free accounts, about 600 for Premium, over 1,550 for Premium+ ([Buffer](https://buffer.com/resources/x-premium-review/)). Observational: subscribers may simply be more active and more skilled.
- **[official]** X's help pages say replies rank higher when the original poster replied, when they come from someone you follow, and when the replier is a paid subscriber; Premium has "larger" and Premium+ "largest" reply prioritisation (X Help Center, [Premium page](https://help.x.com/en/using-x/x-premium); seen through search summaries).
- The published For You code describes no Premium multiplier **[code, README only]**.

Reading: Premium helps his replies sit higher in a thread. It does not make a weak original travel.

### C.5 Links

- **[official, quoted in press]** In late July 2026 Bier said links no longer need to go in a reply, and Musk said X had not penalised link posts "for over a year" ([Free Press Journal](https://www.freepressjournal.in/amp/tech/x-product-head-nikita-bier-confirms-link-penalty-removed-over-a-year-ago-tells-mark-zuckerberg-he-can-post-them-directly)).
- **[study]** Buffer's data to August 2025 showed link posts from free accounts at a median engagement rate of 0% from March 2025, and Premium link posts at 0.25 to 0.3% ([Buffer](https://buffer.com/resources/x-premium-review/)).
- **[code]** No link penalty constant; "open link" has weight 0.2.

Reading: the two disagree, and the study is older. The safe rule does not depend on who is right: the post must work without the click. Show the screenshot, put the link in the bio or a follow-up.

### C.6 Getting paid

- **[official, via press]** Creator Revenue Sharing closed to new members in August and retired on 7 September 2026. Its replacement, the Original Content Rewards Program, needs a Premium subscription, **at least 500 verified followers, and at least 500,000 Home timeline impressions from verified users over 90 days** ([TechCrunch](https://techcrunch.com/2026/08/08/x-replaces-misaligned-revenue-sharing-program-with-original-content-rewards/), [X help page](https://help.x.com/en/using-x/original-content-rewards), which returned 403 to me).
- Original means his own reporting, analysis, pictures, videos, memes; copied or re-uploaded content and reposts "without meaningful transformation" are out. X staff: "Creators should be focused on bringing net new content to the platform instead of maximizing payouts."
- **[secondary, not confirmed on X's page]** Replies and automated content are excluded from payouts.

Reading: replies cannot earn. News reactions written by a model are close to what the program was redesigned to stop paying. His own work with his own screenshots is exactly what it pays for.

### C.7 Growth playbooks

All **[folklore]** unless noted: self-reported, small samples, often written by someone selling a scheduler.

- "80% replies, 20% posts, daily for ten weeks"; reply within 10 to 15 minutes under 5 to 10 larger accounts in your niche; add substance, not praise ([Indie Hackers roadmap](https://www.indiehackers.com/post/how-to-reach-1-000-followers-on-x-twitter-from-scratch-a-complete-2026-roadmap-04c6c210f2), [The Solo Creators](https://thesolocreators.com/learn/grow-on-x-by-replying-not-posting/), [DEV, "500 followers in 30 days"](https://dev.to/jackbuilds/twitter-x-growth-in-2026-how-i-got-500-followers-in-30-days-without-buying-followers-3fm4)).
- A founder who "hustled" (3 to 5 posts a day, 20 accounts, threads, Spaces) got **47 followers in three months**; switching to one substantive post a day written in a weekly 30-minute batch, plus a profile that reads as a landing page with a pinned case study, got 1,842 in the next three ([DEV](https://dev.to/jackbuilds/i-built-in-public-for-3-months-and-got-47-followers-heres-what-actually-works-for-solo-4n07)). He sells a scheduler. His line "automate distribution, not voice" is still the right split.
- Already in this repo: Parker's six rules, the Denche2005 post, the AutoTweet guide, the @ramxcodes study, the Grok conversation (`todo-viral-playbook.md`, `research-grok-premium.md`, `posting-like-ramxcodes.md`). Grok's format multiples ("demo video 8.0x") are third-party figures nobody here verified.

What the folklore and the code agree on:
1. Early replies under niche accounts are how a small account gets seen at all.
2. Replies that the author answers are worth far more than replies that sit there.
3. Originals need proof (a number, a screenshot, a clip) and must stand alone.
4. One niche.
5. The profile must convert the visit: bio, pinned post.

What only folklore says: best hours, thread versus single, "post hourly once you reach 400 views", exact follower-per-impression ratios.

### C.8 Tools other people built

- **Tuitbot** ([github.com/aramirez087/tuitbot](https://github.com/aramirez087/tuitbot)): open source, Rust, MIT. The same shape as Asterick: discovery loops, a 6-signal target score (keyword, follower sweet spot of 1K to 5K, recency, engagement, reply count, type), drafting, an autopilot layer. Its defaults are telling: **approval mode on**, 5 replies a day, 6 posts a day, 1 reply per author per day, the official API for writes, browser writes off because they carry "elevated risk of account restrictions". It has 1,209 commits and 3 stars.
- **socialautonomies** ([GitHub](https://github.com/Prem95/socialautonomies)): auto-post and auto-reply through the API and browser cookies. I did not check its safeguards.
- Commercial reply tools ([Reply Guy extension](https://chromewebstore.google.com/detail/reply-guy-ai-agent-for-tw/ccpkojpgpillcilfhlgnfgheeffcbiee), [Tweetback](https://www.producthunt.com/p/tweetback), X Reply Assistant): they draft, the person reviews and sends.
- A Claude agent definition for X engagement on [21st.dev](https://21st.dev/community/agents/serafimcloud/twitter-engagement-agent): "never sends anything without explicit approval".

Reading: everyone who built this and wrote down limits chose human approval and single-digit daily replies. And a well-built tool of this kind has 3 stars: the tool is not the asset. The account and the work behind it are.

---

## Part D. Answers

### Question 1. Is the pipeline over-engineered?

**Yes.** The clearest way to say it: the system was tuned for three days on fewer than 30 data points, and every bad output got a new subsystem instead of a question about whether the approach was right.

**Why it happened.** Building is nearly free when agents write the code, so the cost that normally stops over-building was missing. The reply prompt shows it: `prompts/reply.md` and `worth.md` now contain rules about one specific bad reply ("under 'Hyderabad is inside me' nothing about airports or baggage claim"). The fix for that reply was three more judge checks, a strength rule for judges, and a new "worth it" model call. The reply itself, "Hyderabad airport baggage claim is always so chaotic", got 4 views. Advice also flipped inside one day: `reply-pipeline-v2.md` told the writer to imitate "That's crazy thing to witness" because it got 12,180 views; `research-grok-premium.md` hours later said those views came from the parent post and banned that shape.

**Why it does not work even when every part works.** A model writing a reply under a stranger's post has no stake, no memory of the person, and nothing it knows that the thread does not. The checks remove what is false or rude. What is left is true, polite and empty: "Wow, that's a serious wake-up call". X's own classifiers are now built to find exactly that.

**What is unnecessary, and what to do with it.** Ordered by how much it costs him against what it returns.

| # | What | Files | Evidence | Verdict |
|---|---|---|---|---|
| 1 | Unattended replies | `autopilot/replies.rs`, the reply half of `autopilot/mod.rs`, `server/autopilot.rs` reply tick, `Ready` queue, `weak_judge`, `voice_pass` | 26 replies, 9 likes, 1 reply back; account risk in C.3 | **Turn off.** Keep the drafting (`engine/reply.rs`) and `send_for_you` for his one-tap send |
| 2 | The news drafting engine | `engine/news.rs`, `rank.rs`, `material.rs`, `dedupe.rs`, `news_rounds` and `keep_ranked` in `engine/pipeline.rs`, `review.rs`, `media.rs`, `mix.rs`, `prompts/editor.md`, `revise.md`, `media.md`, `gifs.tsv`, 18 sources in `asterick.toml`, `ingest_loop`, `engine_loop` | 596 model calls a day, 99 drafts, 61 rejected by him, median 24.5 views against his 107; not what X pays for | **Delete.** Keep one on-demand path: paste a link, get a take (the `DraftStory` tool) |
| 3 | The pairwise reviewer and the two-mode gate | `engine/reviewer.rs`, `store/reviewer.rs`, `server/calibrate.rs`, `autopilot/gate.rs`, `prompts/reviewer_pairs.md`, `reviewer.md`, route `judge`, `reviewer_runs` | 56%, 49%, 43%, 53% against a bar of 70%; 137 calls a day that decide nothing; with his approval it has no job | **Delete** |
| 4 | The posts autopilot gate | most of `autopilot/posts.rs`, `prompts/autopilot_post.md`, the second reader | Has never posted by itself | **Shrink** to: an approved draft is scheduled at the next slot through X's Schedule post |
| 5 | The learning loop | `engine/learn.rs` (study), `reflect.rs`, `store/lessons.rs`, `reflect.rs`, `study.rs`, `learning.rs`, `ledger.rs`, `server/learning_sync.rs`, `learning.rs`, `prompts/reflect.md`, `study.md`, tables `rules` lifecycle columns, `rule_ledger`, `rule_evidence`, `learning_syncs` | 46 syncs and 34 rules in a day from about 40 posts; `trend-engine.md` already said on 11 December that at this size no statistic can be told from chance | **Delete the loop.** Keep a plain list of rules he writes, and his top posts as examples |
| 6 | Voice corpus imports and voice tests | `engine/corpus.rs`, `imports.rs`, `whatsapp.rs`, `voice_check.rs`, `store/corpus.rs`, `server/voice.rs`, `ui/x/VoiceCorpus.tsx`, `prompts/voice_lines.md`, `voice_check.md`, `voice_pass.md`, table `voice_corpus` | 44,374 private chat lines to make replies sound casual; `voice_checks` has 0 rows; how he talks on WhatsApp is not how he should post | **Delete.** Keep `his_voice.rs` (lines from his real X replies, no model) |
| 7 | Remix, format library, home feed reader | `shiplog/remix.rs`, `formats.rs`, `engine/home.rs`, `feed_loop` in `server/shiplog.rs`, `ui/x/FormatsPanel.tsx`, `prompts/remix_breakdown.md`, `remix_formats` | 1 row; an extra automated read of his home timeline every 10 minutes | **Delete** |
| 8 | Search watch and xAI fallback | `engine/search.rs`, `xai.rs`, `comma/lib/x-search.ts`, `server/searches.rs`, `store/searches.rs` | 5 of 6 searches failing; the one that works is "crypto min_faves:100" (46 of 62 candidates, off-niche); the code comment itself says it relies on an undocumented endpoint | **Delete the schedule.** Replace with one X List of 30 to 50 niche accounts |
| 9 | Weekly thread, week plan, encore, timing heat map | parts of `shiplog/make.rs`, `shiplog/timing.rs`, `playbook.rs` | Timers that make more drafts nobody asked for | **Delete**; keep the daily ship log |
| 10 | The provider zoo | `providers/router.rs` (1,974), `day.rs`, `keys.rs`, `gemini.rs`, `openrouter.rs`, `server/bench.rs`, most of `[providers]` and `[routing]` | 35% of `post` calls failed; a whole class of bugs ("the judge fell back to a weak model") exists only because of fallback chains | **Shrink to two routes**: `write` (Claude Sonnet through Relay) and `see` (one Gemini Flash-Lite key for pictures and yes/no checks) |
| 11 | The step timeline for every item | `trace.rs`, `store/steps.rs`, `server/xpages.rs` feed, `ui/x/StepTimeline.tsx`, `Automation.tsx` | It exists so he can audit what ran while he was not looking. If nothing goes out without him, the draft card is the audit | **Freeze**, then delete with the Automation tab |
| 12 | Outside X, but in the way | phone tunnel (`server/remote.rs`, `ui/phone`), knowledge base (`server/knowledge.rs`), `Ability` trait, Skills page, GLM-only chat | Attention and start-up steps, no growth | **Freeze.** Do not touch until the account has a pulse |

**Judges to merge.** Today a reply meets a worth judge, code checks, a claims-fit-noise-sense judge, a judge-strength rule, 17 named checks, a voice rewriter and a second pass. A news post meets code checks, a rubric editor, a claim checker, a reviser, a second reader with three questions, and a pairwise reviewer asked twice. With him approving, all of that becomes: **code checks** (length, typography, copied wording, never-mention, spelling: `checks.rs`, `substance.rs`, `spelling.rs`, `shiplog/guard.rs`) and **one model check** that answers two questions: is every fact in the source, and is this a topic to stay away from.

**What to keep, because it is good:**
- Comma's tab-free reads, the read budget, and `x_compose` with its grants.
- `xlab/publish.rs` and `xlab/checker.rs` (send what he approved, confirm it is on X).
- `store/outcomes.rs` and the numbers behind Your posts.
- `github.rs`, `projects.rs`, `shiplog/collect.rs`, `pick.rs`, `shots.rs`, `capture.rs`, `proof.rs`: facts and pictures from his real work. Nobody else has this input.
- `engine/project.rs` and `engine/pipeline/project.rs`: plan, versions, Retry with a reason. This is already the chat-like flow, one step short.
- `engine/authors.rs`: the reading of watched accounts.
- The never-reply list, pauses on walls, the single SQLite store, the task queue.

Rough size after the cuts: the X pipeline's Rust would drop by something like half. I have not measured it; it is an estimate from the line counts of the files named.

### Question 2. What should the architecture be for a solo developer's account?

Three inputs, one writer, one inbox, his hand on the send.

```mermaid
flowchart LR
  subgraph In[What goes in]
    D[His direction: a note, a link, a screenshot]
    W[His work: commits, numbers, app screenshots, clips]
    L[One X List of 30-50 niche accounts, read slowly]
    M[His own posts and their numbers]
  end

  D --> C[(Context: SQLite + voice.md + rules.md)]
  W --> C
  L --> C
  M --> C

  C --> WR[Writer: one strong model, one call, 3 versions]
  WR --> CK[Code checks + one grounding check]
  CK --> INBOX[Today: drafts of posts and replies]

  INBOX -->|approve, edit, or retry with a reason| HE{Him}
  HE -->|original| SCH[Comma: X Schedule post]
  HE -->|reply| SEND[He sends: one tap, or X's composer prefilled]
  HE -->|retry + reason| WR

  SCH --> X[(X)]
  SEND --> X
  X --> V[Verify it is live]
  V --> N[Numbers: views at 2 h and 24 h, followers, verified followers]
  N --> WK[Weekly page: what worked. He writes the rule.]
  WK --> C
```

The same thing as a list:

| Layer | What it is | Built from |
|---|---|---|
| Collect | Commits, numbers, screenshots per project per day; fresh posts from one List; his own posts | `shiplog/collect.rs`, `shots.rs`, `github.rs`, `engine/authors.rs`, `x.refresh_own` |
| Direct | A box: "what did you do, what do you want to say". Optional link or picture | New, small. It feeds `project::ask_data`, which Retry already uses |
| Write | One call to the strongest model with the material, his note, `voice.md`, 8 of his best posts. Three versions | `engine/project.rs`, `project_writer.md` |
| Check | Code checks, then one model call: facts in source, topic safe | `checks.rs`, `verify.rs` (`unsupported_claim`) |
| Decide | He picks, edits, or says why not | `bip/StoryCard.tsx`, `ReplyItem.tsx` |
| Send | Originals: X's Schedule post, at least an hour ahead. Replies: his tap | `x_compose` grants `schedule` and `reply`, `send_for_you`, `press_for_you` |
| Measure | Views at 2 h and 24 h; followers and verified followers per day | `store/outcomes.rs`, `analytics.rs` |
| Learn | A weekly table. He reads it and edits `rules.md` himself | Replaces the learner |

**Why this shape.**
- **The writer gets the best model and the best material**, and there is one of it. Quality comes from what goes in, and today the money goes on what comes after.
- **One loop that reads X, slowly.** 882 automated reads a day through his logged-in session is its own risk. One List page every 10 to 15 minutes during two reply sessions is under 50.
- **No autonomous decision anywhere.** Then there is nothing to audit, nothing to calibrate, nothing to pause, and no gate to build.
- **Two models.** No fallback chains, so no "which model really answered" problem.
- **Processes.** The job engine is still needed only because the Comma bridge lives in it. Moving the bridge into the Rust server would let X run with one server plus Relay. That is real work with no growth in it, so leave it until the account justifies it.

### Question 3. Auto, assistant, or hybrid?

**Recommendation: hybrid, assistant-first.** Asterick prepares everything on its own. Nothing goes out under his name until he has seen it. For originals, his approval hands the post to X's own scheduler. For replies, he sends each one.

This goes against two decisions of 2026-12-12 ("replies are automatic", "I don't want to click to post anymore"). They are his to make. Here is why I would reverse them, and after that, the least-bad version if he keeps them.

**Account risk.**
- X removed 42,000 accounts for "automating replies using chatbots" in July, suspends accounts for it since May, and its rules name scripting the website as a cause for permanent suspension (C.3). The stated line is "without a human in the loop".
- Asterick's reply channel is allowed 12 an hour from 08:00 to midnight. That is up to 192 a day from an account with about 36 followers. Yesterday's real output was smaller (26), but the settings are the exposure.
- The replies read as generated: "is absolutely terrifying", "is actually insane", "sets up a huge fight over". X now hides replies that look like this even from real people.
- He just paid for Premium. A suspension loses the subscription's value, the handle and five years of account age (it was opened in November 2021).
- There is no compliant way to run it: X requires automated accounts to be labelled, and nobody follows a personal account labelled as a bot.

**What the algorithm rewards.**
- His replies cannot reach anyone's For You (C.1). Their only value is that the author and the thread's readers see a real person worth clicking on. A generic line fails at the one thing a reply is for.
- The big weights are reply (5), quote (5), follow (4), copy link (20), and +15 on replies to originals from mutuals. Every one is earned by a post that a person wants to answer or pass on, and by being someone others follow back. None is earned by volume.
- Mute (-58.8), not interested (-55.72) and report (-234) are what low-effort replies under political posts collect. 9 of the first 13 autopilot replies were under politics and trade news (`review-2026-12-12.md`).
- The cold-start lift applies to originals only, in their first two hours. That is where a small account gets its free look, and it is spent well only on a post with proof.

**Authenticity and what pays.**
- His hand-written originals: median 107 views. Asterick's: 24.5. He rejected 61 of 99 drafts. This was already in `todo-viral-playbook.md` ("the best use of Asterick may be research plus a draft the user rewrites") and in `x-manager-advice-fable.md` ("Autopilot should post nothing model-written today"). The day's data agreed with both.
- The payout program pays for original work and counts only Home timeline impressions from verified users. Replies do not count (C.6).

**His time.**
- Full automation was meant to save time. In practice it consumed three days of building and review, and it will keep doing so, because every odd reply becomes a bug report.
- The assistant mode costs about 30 to 40 minutes a day: 10 minutes on one post about his work (note, pick a version, schedule), two 10-minute reply sessions (10 targets each, a draft on each, edit and send the 5 to 8 that are worth it), 5 minutes answering replies to his own post.
- He is the one who will be asked about these posts in an interview. He should have read them.

**What "chat-like" should mean here.** Not a general chat window. The X Manager chat was used once, and it runs on a 16K-window local model. It should be one box at the top of the page: "What did you ship or learn today? Anything you want to say?" He types two lines or drops a screenshot. Asterick answers with a plan and three versions. He replies "less hype, lead with the number" and gets new versions. `StoryCard`'s Retry with a reason is already that second turn. The first turn is the missing piece.

**If he keeps replies automatic anyway**, the least-bad settings are:
- only accounts on a niche list with 500 to 20,000 followers; remove @Kalshi, @WatcherGuru, @Ledger and the crypto search;
- at most 2 an hour and 8 a day (`per_hour = 2` plus a new daily cap), 1 per author per day;
- only `question` and `add` kinds, and `add` only with a fact from his own profile or work;
- stop the channel for the day on any failed press, any reply under 5 views after an hour, or any X warning;
- and accept that none of this makes it allowed.

### Question 4. Smarter or simpler? What gives the most growth per hour?

**Simpler.** More judges and learning loops have a negative return here, for four reasons.

1. **Judges remove, they do not add.** The output after 40 checks is safe and empty.
2. **Every judge is slower.** Median lag from post to reply was 24 to 27 minutes, with the useful window 15 to 30 minutes. A person with a notification is faster than two rounds of writer and judge.
3. **Every model in a chain is a new failure.** 10 of the first 15 skips were a vision quota. Four runs died with "the judge could not run". `judge_strength` exists because a fallback judged its own writer.
4. **There is nothing to learn from yet.** 23 originals and 12 settled replies cannot support lessons, percentiles, a heat map or a calibrated reviewer. The one "smart" part that was measured scored 50%.

The place to be smarter is the **input to the one writer**: the diff, the number, the screenshot, his two-line note, his eight best posts, and the strongest model he has.

**Changes ranked by growth per hour of his work:**

| # | Change | His time | Why it is worth it |
|---|---|---|---|
| 1 | Fix the profile: real name or a consistent handle, a bio that says what he builds, a pinned post with a demo | 30 min, no code | Every reply's only payoff is a profile visit. Today it lands on "High Sylvie", "upcoming software developer lmao". Follow-from-post is weight 4.0; nobody follows a blank profile |
| 2 | Turn off autopilot replies; drop off-niche accounts and the crypto search; set `press = "schedule"` | 10 min, config | Removes the suspension risk and the off-niche signal |
| 3 | One post a day from his own work, with a screenshot or a short clip, approved by him, scheduled through X | 10 min a day once the box exists; about a day of agent work to add the direction box | The only content that uses the cold-start window well, that X pays for, and that a recruiter will read |
| 4 | Two reply sessions a day from one niche List: 10 fresh targets, a draft each, he edits and sends 5 to 8 | 20 min a day; mostly exists in Suggestions | The one proven way a small account gets seen; done by a person it also builds mutuals |
| 5 | Answer every reply on his own posts in the first hour | 5 min a day; `LivePosts` plus a replies read | Conversation on his own post is the highest positive signal he can cause |
| 6 | A mutuals list: people who answered him or whom he replied to twice, with a follow prompt | A few hours of agent work | The +15 mutual boost is the only relationship reward in the code |
| 7 | A weekly page: followers, verified followers, median views of originals, replies sent, follows per reply | Half a day of agent work | Replaces the learner with something he can act on |
| 8 | Delete the cut list in Question 1 | A day or two of agent work, his review | Fewer things to break, fewer programs to start, a codebase he can explain in an interview |

Items 1 and 2 need no building at all and are worth more than everything else on the list.

### Question 5. What is missing that actually matters for growth?

1. **A niche.** The watched list mixes prediction markets, crypto news, an Indian dev creator and AI. Saved searches include "crypto min_faves:100". The ranking model learns who he is from who engages with him; replies under politics teach it the wrong audience. (That last sentence is my reasoning from how embedding-based retrieval works, not something I read in the code.) Pick: local AI and agents, Rust, and building Asterick, Comma, Relay and Vider in public.
2. **A profile that converts.** Bio, name, pinned demo. Not software. Nothing in Asterick checks or reminds him of it.
3. **His direction as an input.** Everything today starts from a timer. Nothing starts from "here is what I want to say today".
4. **Proof media that moves.** `shots.rs` takes still screenshots of Asterick. A 10 to 30 second screen clip of Comma or Vider doing something is the strongest format a developer has, and there is no capture path for it. (Comma has a `video_frames` tool; that reads video, it does not record one.)
5. **Follow-up on his own posts.** Replies he receives are not fetched or shown with drafts. This was item 6 in `x-manager-advice-fable.md` and item 8 in `todo-viral-playbook.md`, and it is still open.
6. **Relationships.** No list of mutuals, no "people who answered you", no reminder to follow or thank someone. Growth at this size is 50 people who know him, not 50,000 impressions.
7. **The right scoreboard.** The pages show views. The numbers that matter are followers per week, verified followers (8 of the 500 needed), follows per post, replies received, profile visits once X unlocks analytics at 50 followers. `metric_snapshots.followers_at` holds his count when the row is one of his posts (28 to 41), but I found no page that shows followers and verified followers as the headline.
8. **A best-model chat for X work.** `chat = ["glm"]` keeps the X Manager chat on a small local model by the privacy rule. An assistant that takes direction needs Claude. He has to decide whether X-work chat may go to Relay.
9. **A two-week freeze.** No one has yet run this account for two weeks on any single strategy. Without that, no number here means anything.
10. **An honest earning plan.** Target one: 100 followers and 30 verified, by hand, in a month. Target two: a pinned build thread a recruiter can read. Payouts are target five.

---

## Part E. The tabs it should have

Three tabs. The rule: a tab exists only if he does something on it at least weekly.

| Tab | What is on it | Built from | Replaces |
|---|---|---|---|
| **Today** (`/x`) | 1. The direction box and today's story: plan, versions, pictures, approve, edit, Retry with a reason, "Schedule on X". 2. Reply session: up to 10 fresh niche posts, one draft each (more on request), Edit, Send, Skip. Paste a link. 3. Your live posts: replies you have not answered, with a draft | `bip/StoryCard.tsx`, `ReplyItem.tsx`, `LivePosts.tsx`, `XPostCard.tsx` | Suggestions, Build in public |
| **Posts** (`/x/posts`) | 1. Scheduled on X, with Cancel. 2. This week: followers, verified followers, median views of originals, replies sent and received. 3. The table of every post, who wrote it, views at 24 h | `YourPosts.tsx`, the medians part of `Analytics.tsx`, the scheduled rows of `Automation.tsx` | Your posts, the useful part of Automation |
| **Setup** (`/x/setup`) | 1. The List or watched accounts, never-reply list. 2. Voice and rules: one editable text and his pinned example posts. 3. Projects that may be posted about. 4. Reading on or off, and a plain log of the last 50 actions and errors | `Setup.tsx` Accounts, `RuleRow.tsx`, `bip/Projects.tsx` | Setup's three segments, the rest of Automation |

**Cut:**

| Cut | Why |
|---|---|
| Automation tab, the step timeline, model-per-step lines | It audits unattended work. There will be none. Keep a plain log in Setup |
| Suggestions: news stories fold, "Draft next story", news draft cards, held and waiting states, mix buckets | The news engine goes |
| Build in public: the posting bar about autopilot, rest time and gates | Approval replaces them |
| Your posts: daily bars, weekday-by-hour heat map, engagement-rate deltas, the Formats panel, the ship log panel | No data to support them; the ship log lives on Today |
| Setup: "What it learned" (reviewer score, ledger, Noticed, lessons), "Your voice" (import sources, the judge test) | The learner and the corpus go |
| The status line under the tabs | It reports on autopilot |

Outside X Manager: leave Chat, Projects, Skills, Settings, the phone app and Job Manager alone for now. Do not spend time removing them. Add Build in public to `shell/places.ts` until the tabs merge, so the palette can reach it.

---

## Part F. Action plan

### Today, 40 minutes, no code

1. **Turn off autopilot replies**: the Replies switch on Automation, or `[autopilot.replies] enabled = false`.
2. **`[autopilot.posts] press = "schedule"`**, so anything that does go out sits on X's scheduled list for an hour first.
3. **Stop the timers that make noise**: `[engine] draft_every_minutes = 0` (this disables the drafting loop, `Config::draft_every`), `[ship_log] remix = false` and `home_feed = false`, `[x_search] enabled = false`.
4. **Unwatch** @Kalshi, @WatcherGuru, @Ledger and anything not about AI, dev tools or building. Keep 20 to 40 accounts between 500 and 50,000 followers in his niche, plus a handful of big ones.
5. **Fix the profile** by hand: name, bio ("Building Asterick, a local-first agent harness, in Rust. Comma, Relay, Vider."), a pinned post with a screenshot or clip.

### This week

| Day | Do | Size |
|---|---|---|
| 1 | Add the direction box above today's story: a note, an optional picture or link, a project. It calls the existing project pipeline (`project::ask_data` already takes a retry reason). Make Build in public the index tab | Small to medium, agent work |
| 2 | Reply session: Suggestions shows niche targets only, one draft first, Send through `send_for_you`. Cap the list at 10. No autopilot rows | Small |
| 3 | Replies on his own posts in the first hour: read them, show them under "Your live posts" with a draft | Medium |
| 4 | The weekly numbers on Your posts: followers, verified followers, median views of originals, replies sent and received | Small |
| 5 to 7 | **Build nothing.** Post one thing a day about his work. Send 10 to 15 replies a day by hand. Answer every reply | His 30 to 40 minutes a day |

### Delete, one subsystem per commit, tests green after each

In this order, because each is independent of the next:

1. News engine: `engine/news.rs`, `rank.rs`, `material.rs`, `dedupe.rs`, `review.rs`, `media.rs`, `mix.rs`, `news_rounds`, `keep_ranked`, `ingest_loop`, `engine_loop`, the sources in `asterick.toml`, prompts `editor.md`, `revise.md`, `media.md`, `gifs.tsv`, `NewsRow.tsx`, `DraftNextButton.tsx`.
2. Reviewer and gate: `engine/reviewer.rs`, `store/reviewer.rs`, `server/calibrate.rs`, `autopilot/gate.rs`, `reviewer_pairs.md`, `reviewer.md`, the `judge` route.
3. Learner: `engine/learn.rs`, `reflect.rs`, `store/lessons.rs`, `reflect.rs`, `study.rs`, `learning.rs`, `ledger.rs`, `server/learning_sync.rs`, `learning.rs`, `reflect.md`, `study.md`, `components/LearningSync.tsx`, `components/learning.ts`.
4. Voice corpus: `engine/corpus.rs`, `imports.rs`, `whatsapp.rs`, `voice_check.rs`, `store/corpus.rs`, `server/voice.rs`, `VoiceCorpus.tsx`, and drop the `voice_corpus` table (44,374 lines of private chat that no longer has a use).
5. Remix, formats, home feed: `shiplog/remix.rs`, `formats.rs`, `engine/home.rs`, `feed_loop`, `FormatsPanel.tsx`, `remix_breakdown.md`.
6. Search watch: `engine/search.rs`, `xai.rs`, `server/searches.rs`, `store/searches.rs`, `comma/lib/x-search.ts`.
7. Replies autopilot and the posts gate: `autopilot/replies.rs` down to `send_for_you`; `autopilot/posts.rs` down to slot and `press_for_you`; `worth.md`, `voice_pass.md`, `autopilot_post.md`.
8. Automation tab, `StepTimeline.tsx`, `trace.rs`, `store/steps.rs`.
9. Routing: two routes, two providers.

If deleting feels too final this week, items 1 to 6 are already off after the config changes above. The deletion can wait for a quiet day. It should not wait for long: dead code is context every future agent session has to read.

### Rules for the next two weeks

- No new judge, check, model, provider, loop or tab.
- No prompt edit in response to a single bad output.
- No design doc.
- One page of numbers on day 14: followers, verified followers, median views of originals, replies sent, replies received, follows gained. Then decide what to build.

### What "working" looks like on day 14

| Number | Today | A fair two-week target |
|---|---|---|
| Followers | about 36 to 41 | 80 to 120 |
| Verified followers | 8 | 15 to 25 |
| Median views, originals about his work | no data (Asterick's news posts: 24.5; his own: 107) | at or above 107 |
| Replies received on his own posts | near 0 | several a week |
| Replies he sent by hand | 5 measured | 150 or more |

These targets are my judgment, not a forecast from data. If originals about his work with proof stay under his median after 10 posts, the problem is the niche or the profile, and more software will not fix it.

---

## Part G. What I am unsure of

- **The follower count.** `metric_snapshots` shows 28 until 11 December and up to 41 on 12 December; `research-grok-premium.md` measured 36 earlier today. I cannot say what caused the rise: Premium, his own posts, or the replies.
- **Whether X can see Comma.** Comma reads pages in his own session and types through the Chrome debugger. I found no evidence X detects it and none that it does not. The rules forbid it either way, and X's reply-spam detection works on the text and pattern of the replies, not only on how they were typed.
- **X's pages I could not open.** `help.x.com` returned 403 for the Automation rules and the Original Content Rewards page. The automation-rule wording is from a search engine's summary of the page; the reward thresholds are from TechCrunch. "Replies are excluded from payouts" is from secondary sources only.
- **Production weights.** `param.rs` holds defaults behind feature switches. X can run different values. The model that turns a post into probabilities is not public.
- **Press reports about Nikita Bier.** The 42,000-accounts quote is direct. The May suspension story and the September Paul Graham story have no direct quotes, and sources disagree on whether Bier still leads product.
- **The newest code has not run.** The reply "sense" checks and the project versions and Retry flow were merged within 25 minutes of when I read the database. `story_versions` is empty. My judgment of the project pipeline is from reading the code, not from its output.
- **The UI.** Described from source. I did not open the app, by instruction.
- **Views are latest readings**, not settled 24 h numbers, for today's replies.
- **The size of the cut.** "About half of the X pipeline's Rust" is an estimate from file sizes, and the audit notes that many big files are half tests.
- **Earlier fixes.** `review-2026-12-12.md` listed five measurement bugs. Migration 0032 and later commits suggest some were fixed. I did not verify each.
- **The earlier docs' algorithm claims I could not confirm:** the `PROMOTES_*` and `NEGATIVE_SENTIMENT` labels, and every format multiple and best-hour figure that came from Grok.
- **Whether the search watch should go entirely.** Finding niche posts is a real need. I recommend a List because it is one stable page and no undocumented endpoint, but a manual "run this search now" button would be a fair middle.

---

## Sources

X's code and pages:
- [xai-org/x-algorithm](https://github.com/xai-org/x-algorithm), [`param.rs`](https://raw.githubusercontent.com/xai-org/x-algorithm/main/home-mixer/params/param.rs), [README](https://raw.githubusercontent.com/xai-org/x-algorithm/main/README.md), [`BIDIRECTIONAL_BOOST_CHANGE.md`](https://raw.githubusercontent.com/xai-org/x-algorithm/main/docs/BIDIRECTIONAL_BOOST_CHANGE.md)
- [X Automation rules](https://help.x.com/en/rules-and-policies/x-automation) (403 to me; quoted through search)
- [X Original Content Rewards Program](https://help.x.com/en/using-x/original-content-rewards) (403 to me)
- [X Premium help page](https://help.x.com/en/using-x/x-premium) (through search)

2023 weights:
- [Knight First Amendment Institute: Twitter showed us its algorithm](https://knightcolumbia.org/blog/twitter-showed-us-its-algorithm-what-does-it-tell-us)
- [Social Media Today: open source algorithm ranking factors](https://www.socialmediatoday.com/news/x-formerly-twitter-open-source-algorithm-ranking-factors/759702/)
- [TechTimes: the 15 May 2026 update](https://www.techtimes.com/articles/316791/20260518/xais-may-15-update-makes-xs-phoenix-ranking-engine-fully-runnable-one-reply-outweighs-150-likes.htm)

Reply automation and enforcement:
- [Search Engine Journal: X live-tweets its fight against chatbot spam](https://www.searchenginejournal.com/x-live-tweets-its-fight-against-chatbot-spam-in-real-time/)
- [PiunikaWeb: X suspends accounts for AI replies](https://piunikaweb.com/2026/05/28/x-suspend-accounts-ai-replies/)
- [PiunikaWeb: X API blocks automated spam replies](https://piunikaweb.com/2026/02/24/x-api-blocks-automated-spam-replies/)
- [roboin.io: X limits API-based automated replies](https://roboin.io/article/en/2026/02/24/x-limits-api-based-automated-replies-to-combat-engagement-farming/)
- [TechWeez: X and AI-generated bot replies](https://techweez.com/2026/09/03/x-ai-generated-bot-replies/)
- [The Block: crackdown on AI-led reply spam](https://www.theblock.co/post/385847/) (not opened; listed in search)
- [Digg: Paul Graham on hidden replies](https://digg.com/ai/p8ucc9sh)

Premium, links, payouts:
- [Buffer: Does X Premium really boost your reach?](https://buffer.com/resources/x-premium-review/)
- [Free Press Journal: link penalty removed](https://www.freepressjournal.in/amp/tech/x-product-head-nikita-bier-confirms-link-penalty-removed-over-a-year-ago-tells-mark-zuckerberg-he-can-post-them-directly)
- [TechCrunch: X replaces revenue sharing with Original Content Rewards](https://techcrunch.com/2026/08/08/x-replaces-misaligned-revenue-sharing-program-with-original-content-rewards/)

Playbooks (self-reported):
- [Indie Hackers: 1,000 followers from scratch, 2026 roadmap](https://www.indiehackers.com/post/how-to-reach-1-000-followers-on-x-twitter-from-scratch-a-complete-2026-roadmap-04c6c210f2)
- [The Solo Creators: grow on X by replying, not posting](https://thesolocreators.com/learn/grow-on-x-by-replying-not-posting/)
- [DEV: I built in public for 3 months and got 47 followers](https://dev.to/jackbuilds/i-built-in-public-for-3-months-and-got-47-followers-heres-what-actually-works-for-solo-4n07)
- [DEV: 500 followers in 30 days](https://dev.to/jackbuilds/twitter-x-growth-in-2026-how-i-got-500-followers-in-30-days-without-buying-followers-3fm4)

Tools:
- [Tuitbot](https://github.com/aramirez087/tuitbot)
- [socialautonomies](https://github.com/Prem95/socialautonomies)
- [Reply Guy extension](https://chromewebstore.google.com/detail/reply-guy-ai-agent-for-tw/ccpkojpgpillcilfhlgnfgheeffcbiee)
- [X/Twitter Engagement Agent on 21st.dev](https://21st.dev/community/agents/serafimcloud/twitter-engagement-agent)
