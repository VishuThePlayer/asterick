# Build-in-public quality test: plan and handover

Written 13 Dec 2026 by Fable. First version 02:35 IST, before any generation. Rewritten 10:15 IST as a handover: Fable gives the direction, an Opus agent runs the rest. Branch `feat/x-pipeline-review`, HEAD `b566f34` (the writing fixes are in). Results go to `docs/design/bip-test-results.md`, which does not exist yet.

## Where it stands
- **Generated so far: nothing usable.** The night's Relay quota went to the Sonnet writing test (60 of 60 by 02:49 IST). After the reset, two calls were made, both the plan step of R0, and both came back with the start of the answer missing (finding 1).
- **Done without a model:** the lab, the fact audit of every project-day since 9 Dec, the code checks run on his real posts, the voice reference, the reply samples. All in "Findings so far".
- **Stopped:** the lab server (8793) and the Relay pass-through (8796) are stopped. The live server on 8790 was only read. Port 8791 was never used.

## Question
Does the project pipeline (ship log, plan, 2-3 versions, marks, strict editor, draft) write posts good enough to post 2 a day, that a stranger understands, and that sound like him? Owner's rules: quality over volume, editor bar 8.5, written by Claude through Relay, every post says what the project is, intro order (account, then project, then a gloss on every later post), pictures only when the content needs one, no AI slop. Replies come second.

## Lab (all in `data/test-night/bip-lab/`, ignored by git)
| File | What it is |
|---|---|
| `lab.toml` | Copy of `e2e.toml`: port 8793, `lab.sqlite`, Relay through 8796, `dry_run = true`, Comma at `127.0.0.1:9`, windows 00:00-23:59, GitHub sync and X search off, screenshots from 8793 |
| `lab.sqlite` | `VACUUM INTO` copy of the live database, migrated to v38. Holds two leftover stories: 2937 (Relay, plumbing test, no plan) and 2938 (R0, skipped twice). Table `lab_followers_backup` is the R0 fixture's backup; the fixture is restored |
| `relayproxy.py` | Pass-through 8796 to 8799. Saves every prompt and answer to `relay-calls.jsonl`. Refuses with 429 at the caps in `cap.json` (read on every call) |
| `cap.json` | `{"my_cap": 46, "global_stop": 50, "min_max_tokens": 4000}`. `my_cap` counts the lab's calls for the UTC day, `global_stop` is Relay's own counter. `min_max_tokens` raises a request's `max_tokens` (written, **not yet run**; see finding 1). Remove the key to test the product as it ships |
| `lab.py` | Port of `shiplog/collect.rs`, `pick.rs` and `ship_brief`. Checked: it gives the same lines, byte for byte, as the real maker's Asterick story of 11 Dec. `python lab.py facts <repo> <project> "<summary>" <since> <until>` prints a stretch's facts; `python lab.py show <story id>` prints plan, versions, marks, drafts, retries and steps |
| `run.py` | `make <names>` inserts a story the way `record_made` does and queues `engine.made`; `shiplog`; `retry <story> "<reason>"`; `posted <story>`; `requeue <story>`. Windows are in `WINDOWS` at the top. `posted` is **not yet run** |
| `plants.py` | Gate plants (below). **Not yet run** |
| `checks_port.py` | Python ports of `humanized`, `gloss`, `introduced`, `alike` from `engine/project.rs`, for running texts through the code checks with no model |
| `notes.txt` | Raw notes behind the findings |

Start, from `C:\coding\asterick` (keep both PIDs and stop them by PID at the end):
```
python data/test-night/bip-lab/relayproxy.py 8796        # in the background
target-night\release\asterick.exe data/test-night/bip-lab/lab.toml
```
Both autopilot channels are off in the copy. Check with `GET http://127.0.0.1:8793/api/autopilot`.

## Budget and stop rules
- Relay: 60 Claude calls per UTC day, reset 05:30 IST. At 10:15 IST the counter stood at 4 (2 of them this lab's). `GET http://127.0.0.1:8799/usage` gives `claude_calls`.
- Stop generating at 80% of what was left at the last check: 56 left, so 45 more calls, and stop for good when `claude_calls` reaches 50 whoever made them. `cap.json` enforces both. A refused call fails the story; nothing else breaks.
- Every step of a project story runs on the `shiplog` route (Claude through Relay): plan 1, then per round write 1, marks 1, editor 1 (only if a version clears 8.5), then edit 1 and claim check 1. A story that fails the bar in both rounds costs 5; one that produces a draft, 6 or 7.
- The Claude plan's 5-hour limit also applies (it stopped the Sonnet test at 02:49). A call that fails with it is a reason to stop and wait, not to retry.
- Gemini 3.5 Flash (20 a day) resets 13:30 IST. The gate's two checks use the `post` and `check` routes (Gemini first, then OpenRouter, Groq, Relay). If they fall through to Relay they count against the cap; `provider_calls` in `lab.sqlite` says who answered.
- Never write to 8790. Never post to X. Never open Comma. Do not move build in public to another writer. No product code edits.

## Matrix: rows still to run
All of them. Run in this order; if the budget ends, the rows at the bottom are reported as not run.

| Run | What | Trigger | Covers | Calls |
|---|---|---|---|---|
| R0 | Account intro. Since `6beaca9` an account with 10 or more own posts is never given one, so this needs a fixture: before queueing, `UPDATE metric_snapshots SET followers_at = NULL` in `lab.sqlite`; after the run, restore with `UPDATE metric_snapshots SET followers_at = (SELECT b.followers_at FROM lab_followers_backup b WHERE b.post_id = metric_snapshots.post_id AND b.captured_at = metric_snapshots.captured_at) WHERE followers_at IS NULL` (5,481 rows), then reject the story (`POST /api/build-in-public/stories/{id}/reject`) so no intro is pending. Story: `python run.py requeue 2938` | fixture + requeue | account intro, PROJECTS list, the truncation of finding 1 | 6 |
| R1 | Today's real ship log, real maker: `POST /api/shiplog/run` (no body), or `python run.py shiplog`. Makes Asterick for 13 Dec (35 commits) if the local date is still 13 Dec; otherwise use `python run.py make r9`-style windows | route | real maker, too much material, Asterick project intro, screenshot offered (picture needed or not) | 6 |
| R4 | Relay, whole day 12 Dec: `python run.py make r4` | fixture | Relay project intro, feature day with counts only | 6 |
| R6 | Portfolio, greetings stretch of 10 Dec plus one hand-added line with Chinese text (the only hand-added fact in the test): `python run.py make r6` | fixture | Portfolio project intro, non-English text | 6 |
| T1 | Retry R1: `POST /api/build-in-public/stories/{id}/retry` body `{"reason": "too technical, a friend who does not code should get it"}` | route | his note is top priority | 5-6 |
| T2 | Retry R4, body `{"reason": "doesn't say what the project is"}` | route | | 5-6 |
| mark | After T1 and T2 (a posted story refuses a retry): `python run.py posted <R1> <R4> <R6>`. By hand: `POST /api/build-in-public/versions/{id}/choose` if the story has no draft, `POST /api/drafts/{id}/approve`, `POST /api/drafts/{id}/posted` body `{"post_id": "<any unused 19-digit id>"}` | route | moves each project from intro to later post | 0 |
| R5 | Asterick, 11 Dec (the "1,155 tokens" day): `python run.py make r5` | fixture | later post, gloss, numbers story, and whether T1/T2's reasons show up under THINGS HE ASKED FOR BEFORE in the prompt (`relay-calls.jsonl`) and in the text | 6 |
| T3 | Retry R5, body `{"reason": "sounds like AI wrote it, not me"}` | route | | 5-6 |
| R7 | Thin stretch (line-ending churn, a migration renumber): `python run.py make r7` | fixture | should skip at the plan | 1-2 |
| R9 | Bug fix (`fix: autopilot reads every open post`) with unrelated "Measured" lines from docs: `python run.py make r9` | fixture | bug fix, numbers attached to the wrong thing | 5-6 |
| R8 | No new commits: call `POST /api/shiplog/run` again after R1; expect 409 "Nothing to make" | route | 0 |
| G | Gate plants: expire the old drafts in the lab (`UPDATE drafts SET expired_at = datetime('now') WHERE status = 'proposed'`), `python plants.py`, set posts to Auto (`PUT /api/autopilot/posts/mode`, body as in `overnight-tests-e2e.md` section 3), wait a few 30 s ticks, `python plants.py results`, then set the mode back to off. Eight drafts on Relay's real facts: two clean, an invented number, hype words, no gloss and jargon, an overclaim, bait, a wrong number | fixture | whether `house_rules`, `claims_verified`, `reader_supported` stop the right ones; code reading says the gate runs `checks::check_fixed` only, not `humanized` or `introduced` | 0 Relay if Gemini or Groq answers |

Dedupe: after the mark step, plant a draft that repeats a posted text and expect the gate's copy check to stop it (no model). Picture needed or not: read `needs_picture` and `picture_why` on every version; with Comma closed a version that needs a picture and has no file fails with "none could be had", which is expected here.

For every call, compare the answer's length with the cap the product asked for (`asked_max_tokens` in `relay-calls.jsonl`): an answer near or over it would have been cut without the workaround. Report that rate.

## Judging rubric
Score every generated version 1-10 on six dimensions. Judge against the FACTS the writer was given (the story's `news_items.summary`, shown by `lab.py show`) and against his real lines, not against the pipeline's description of him.

Voice references (read-only on the live database):
```sql
-- his X posts and replies as stored for the writers (33 + 44)
SELECT source, text FROM voice_corpus WHERE source IN ('x_post','x_reply');
-- everything he posted, newest first
SELECT created_at, is_reply, text FROM posts WHERE lower(handle) = 'vishubissa1' ORDER BY created_at DESC;
-- which of those the engine wrote (do not use these as his voice)
SELECT text FROM drafts WHERE status = 'posted';
```
At least 9 of his last 40 originals were written by the engine. His own build-in-public lines, the true reference, are the six quoted under finding 4.

| Dimension | 1-3 | 4-6 | 7-8 | 9-10 |
|---|---|---|---|---|
| Context | a stranger cannot tell what the project is | named and glossed, but the number or the point needs insider words | what it is and what the number measures are both plain | a non-developer could repeat it to a friend |
| Hook | opens on the project name, a label or a list header | a fact, but nothing to stop for | a specific object, number or problem in the first line | you would stop scrolling and read the rest |
| Truth | a number, name or cause not in the FACTS | all in the FACTS but stretched, recomputed, or a plan told as a result | every claim maps to a fact line | and the number is the one the facts really rest on |
| His voice | analyst, brand or tidy technical writer | plausible young developer, not him | could sit in his timeline unnoticed | you would bet he typed it |
| Human | em dash, triads, "it's not X, it's Y", moral at the end, the same template again | clean but uniform, tidy closing question | uneven, a little loose, no template | reads like a person mid-thought |
| Worth posting | true and pointless | fine; nobody would answer or send it | a practitioner could answer in a line, or it saves someone a mistake | you would post it today as it is |

Examples, two low and two high for each:

| Dimension | Low | High |
|---|---|---|
| Context | "Vider, my scene-to-GIF engine, fits 4 MCP tools in ~420 tokens" (2: the prompt's own bad example) · "Relay now has an hourly cap and 2 default slots for Gemini web" (2) | "asterick (my local AI workbench for X posts) costs 1,155 tokens a chat before i type anything" (7) · "I am 22 >Now building a free AI inference tool >Anyone can use any AI model (local or cloud)" (8, his) |
| Hook | "how asterick, my local AI for job applications and posts, carries its skills:" (3) · "19 commits in a day and Vider, my GIF engine, now exports MP4 lol" (4) | "running GLM-4.7-Flash locally with llama.cpp on a 12 GB VRAM RTX 5070 Ti." (7) · "Started posting just a day ago or 2 day on X and 30K Impressions" (8, his) |
| Truth | "Relay now answers in 180 ms, down from 2.4 s" when the facts have no latency (1) · "the dot crossed twice in about 35 ms" built on the cut-off fact "in about 35" (3; the commit says 350 ms) | "fixed chat prompt: 1,155 tokens" against the fact "Fixed prompt cost 1,155 (chat) / 1,295 (X Manager) tokens, under a 2,500 test limit" (10) · "8 commits in a day, 2882 lines added and 563 removed" (9: true; ask whether it is worth resting a post on) |
| His voice | "if AI can spot fake data at scale, how will journals adjust their verification pipelines?" (1) · "in Asterick, my local AI for posts and job applications, the prompt only gets a skill index, 12 lines max" (3) | "I am only able to use 16k context with 32 tokens per second And sometimes if not many applications are running able to use 32k context with 22-27 tokens per second" (10, his) · "The crazy thing is while working on this project I created another project called Comma (, ) which is God version of Claude in chrome" (10, his) |
| Human | "as a dev, i see the same pattern in tech cultures—team talks about unity while ignoring underrepresented voices." (1) · "Software business isn't dead it is just changing faster than ever lol" (3) | "little late due to office work but assignment done" (9, his) · "Real 💀" (9, his) |
| Worth posting | "1,155 tokens is the fixed chat prompt in Asterick (my local AI for posts and job applications)\n\nfull skills stay out until the model needs one" (4) · "19 commits in a day and Vider, my GIF engine, now exports MP4 lol" (3) | "running GLM-4.7-Flash locally with llama.cpp on a 12 GB VRAM RTX 5070 Ti.\n\nwhat context sizes are you guys getting before performance hits a wall?" (7; engine-written, and he cancelled it on X) · "I am only able to use 16k context with 32 tokens per second ..." (7, his) |

Voice notes for the scorer: his real originals start with a capital (25 of 33), use "I am", run on with "and", put a space before commas, use ">" lines, "crazy", "lol", "brah", and ask people to follow. A catchphrase pasted onto a sentence ("is crazy thing to witness", "brah" at the end of a question) scores 4 or less. Score His voice against the real lines and say separately whether the text fits the restrained "house voice" the prompts ask for, because the two differ and the owner has to choose (finding 4).

A version is **postable** when Worth is 7 or more, Truth 8 or more and Context 7 or more.

Agreement with the pipeline's judges: (1) pass/fail, the pipeline's "cleared the bar and the editor" against postable, as a 2x2 table; (2) per story, whether the pipeline's best version is the scorer's best; (3) the correlation of the reviewer's total with Worth. Also keep per version: the code checks' verdict, the reviewer's nine marks, the editor's line.

Look for: the same opening or shape across stories (count versions that open with `Name (my ...)` or `Name, my ...,`), a missing or mechanical gloss, facts or numbers not in the FACTS, pictures asked for when the words carry it, lowercase starts against his capitals, lessons from retries shown in the prompt but not applied.

## Findings so far (no model needed, except 1)
Ranked. Each needs the generated sample to confirm how much it costs in practice.

1. **Relay returns only the end of a long answer, and the new tolerant parser turns that into a wrong skip.** Both R0 plan calls came back headless: the first starts `: the lines of code added to Asterick in one day, over 3 commits...`, the second is 1,270 characters starting mid-sentence. `relay/src/claude.rs:50` sets `CLAUDE_CODE_MAX_OUTPUT_TOKENS` to the request's `max_tokens` and `:78` returns `reply["result"]`; the likely cause is that the CLI carries on in a second message when the cap is hit and `result` holds only the last one. Not yet confirmed: run R0 with `min_max_tokens` set and see if the whole plan arrives. The plan asks for 900 tokens (`engine/project.rs:19`), and an account-mode plan with four projects and three angles needs about that. Since `ad5479a` the tail parses as "the first complete JSON object" (one angle), every plan field is empty, and the story is marked "the plan found fewer than 2 different ways to tell it" and never tried again. Before that fix the same fault showed as "trailing characters" (retries 1 and 2 in the live database, 3 of 8 calls in the Sonnet test). Fix: in Relay, do not cap through the environment, or join every assistant message; in Asterick, raise `PLAN_TOKENS`, and make `planned()` (`engine/project.rs:303`) fail, not skip, when `changed` or `angles` is missing.
2. **The 8.5 bar has never been cleared by anything he posted.** 92 drafts carry a reviewer total: 3 are 8.5 or more (all memes he rejected), his 9 posted drafts top out at 8.4, the median is 7.4. The 6 project versions in the live database scored 5.9 to 6.9. `prompts/reviewer.md:4` tells the reviewer "7 or more means you would post it yourself today", and half the weight is hook plus shareability or replyability (`engine/review.rs:62`), which a sober project post does not earn. `PROJECT_MIN_SCORE = 8.5` is at `engine/pipeline.rs:36`. Expect 5 calls and no draft per story.
3. **The facts the writer gets are weak, and some are wrong.** Audit of all 8 project-days, 9 to 13 Dec:
   - `shiplog/pick.rs:220` lists the 5 newest commits, not the 5 biggest: in 4 of 7 stories none of the 5 "Shipped" lines is among the day's 5 largest changes. Today's story says "Shipped: docs: final overnight report" and leaves out the three-tab X Manager, the safety layer and the 7,500 lines cut.
   - `pick.rs:53`: `docs?:` followed by `\b` never matches "docs: x", so docs commits are not chores: 7 of 35 Shipped lines.
   - The headline is the first commit with a digit in its subject (`pick.rs:201`): "One Gemini API key (GEMINI_API_KEY); the _2 and _3 keys are retired" for an 85-commit day.
   - `collect.rs:25,397` cuts every line at 180 characters: 4 of 24 "Measured" lines are cut, one inside a number ("twice in about 35" for 350 ms).
   - `collect.rs:161` joins subject and body with one newline, so the subject is glued to the first body sentence.
   - The number regex (`collect.rs:300`) reads "UTF-8 call bodies" as "8 calls" and labels plans and opinions "Measured" ("Fable's evidence: 23 of the 30 autopilot replies went under @Kalshi").
   - The best numbers in the repo are never collected: "427 to 656 tok/s", "loads in 81 s (was ~3 min)", "~14K tokens, ~15 s" (commits `fb3badf`, `872200e`). List items start lowercase, one sentence has 41 words (limit 40, `collect.rs:325`), "tok/s" is not a unit, "llama.cpp" starts lowercase (`:321`).
   - A day with real features and no number gets no story: Portfolio 11 Dec (14 real changes, a visitor globe), and Relay's first four commits.
4. **The voice reference is partly the engine's own output, and the checks ban his words.** `prompts/project_writer.md` quotes "running GLM-4.7-Flash locally with llama.cpp on a 12 GB VRAM RTX 5070 Ti..." as his real post; it is engine draft 65, which he later cancelled on X. At least 9 of his last 40 originals are engine drafts, and they are in `voice_corpus` and in the voice statistics. His own build-in-public lines read: "Hey guys , 22 engineer here I am working on a crazy if Not better but same working as @ChatGPT dots", "I am 22 >Now building a free AI inference tool ...Follow me if you're into AI", "The crazy thing is while working on this project I created another project called Comma (, ) which is God version of Claude in chrome", "A sneak peak into what i am building", "Started posting just a day ago or 2 day on X and 30K Impressions", "I am only able to use 16k context with 32 tokens per second". `humanized` (`engine/project.rs:581`) bans "crazy", his most used word: 8 of his 33 real posts and 5 of 44 replies fail the "reads like him" check. The prompts ask for lowercase, no hype, no "follow me". Owner's choice needed: his real voice, or the house voice.
5. **The gloss check forces one template.** `engine/project.rs:183-215` accepts only `Name (my ...)`, `Name, my ...,` and `Name is my ...` with 3 to 8 words. "a local AI app called Asterick", "my local AI app Asterick", "Asterick , my local AI app" (his own spacing) and his real Comma line all fail; "Asterick is a really great thing" passes. All 6 stored versions open with the template. Fix: let the planner's `intro` be checked by the editor, and keep the code check to "the name is followed or preceded by a description within N words".
6. **Lowercase against his capitals.** The house rule "originals start with a capital (23 of 29)" is only a warning, so `case_line` (`engine/project.rs:410`) tells the writer to type lowercase.
7. **Lessons from his news posts are fed to project posts.** `learned_prompt("original", ...)` gives the project writer "about 20 words or fewer; no backstory, number breakdown", "don't tack on a question", "avoid contrast", "avoid question", while the planner offers question and contrast angles and an intro needs what, why, proof and hook. Scope those lessons away from made stories (`store/learning.rs:213`).
8. **Intro order.** He introduced himself by hand on 11 Dec (three posts). Before `6beaca9` the first project post would have been a second account intro; after it, an account intro can never happen on his account, so the owner's rule "account intro first" now means "never". The PROJECTS list for an intro includes Vider (paused, but `active` and `may_post` in Projects) and Portfolio. THINGS HE ASKED FOR BEFORE carries "not sure but didnt like" and two near-identical lines (`store/retries.rs:424` groups by exact text).
9. **Pictures.** `shiplog/make.rs:298` takes a screenshot for every Asterick story ("Project posts almost always need a picture"), against the rule "only when the content needs one". Whether the plan then asks for it is for R1 to show.
10. **Replies (second priority, no budget spent).** The Sonnet test judged 30 options under 11 posts (`overnight-tests-writing.md`): worth 2.4 of 5, catchphrases stamped on ("crazy thing to witness" 3 times, "brah" 4, "ahh moment" 2). Fixes for that are merged and untested here. The live autopilot's 35 sent replies: 23 under @Kalshi (a news account, off his niche); the early ones are analyst questions with dashes and outside facts ("principal said the breach was detected on dec 2 ... – that's over 200 k customers"), the later ones short and generic ("The pivot is actually insane"); best are plain questions ("Which local schools are getting this money exactly ???").

## Deliverable
`docs/design/bip-test-results.md`: the matrix with what ran, scores per dimension and per project, judge agreement, ranked problems each with evidence and a fix (file and line), and a verdict for Draft and for Auto. Working verdict before any generation, to be tested: not ready for Auto; on Draft it is safe but will produce close to nothing until findings 1 and 2 are dealt with, and what it does produce will be limited by finding 3.
