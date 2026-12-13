# Build-in-public quality test: results

Run 13 Dec 2026, 10:10-11:10 IST, by an Opus agent from Fable's plan (`bip-test-plan.md`). Binary `target-night/release/asterick.exe` built from `b566f34`, lab server on 8793 (dry run, Comma at `127.0.0.1:9`), Relay through the logging pass-through on 8796. Relay's fix `2e52502` (16000 floor on the CLI output cap) was live, so the lab's `min_max_tokens` key was removed: this is the product as it ships. 8790 was only read; nothing went to X or Comma.

Budget: 42 lab calls on Relay (Relay's counter 43, with one from a Relay self-test). R9 was not run, because its 5 calls would have passed the plan's stop at 45. `cap.json` was cut to 44 before the gate step, so nothing more could reach Relay.

## Matrix
| Run | Story | Ran | Calls | Versions | Passed code checks | Cleared 8.5 | Draft |
|---|---|---|---|---|---|---|---|
| R0 account intro (fixture, requeue 2938) | 2938 | yes | 3 | 6 (V7-V12) | 0 | - | no |
| R1 today's ship log, real maker | 2939 | yes | 5 | 6 (V13-V18) | 3 | 0 | no |
| R4 Relay 12 Dec | 2940 | yes | 5 | 6 (V19-V24) | 4 | 0 | no |
| R6 Portfolio greetings + Chinese line | 2941 | yes | 5 | 6 (V25-V30) | 5 | 0 | no |
| T1 retry R1 "too technical..." | 2939 | yes | 5 | 6 (V31-V36) | 4 | 0 | no |
| T2 retry R4 "doesn't say what the project is" | 2940 | yes | 5 | 6 (V37-V42) | 4 | 0 | no |
| mark (best version chosen by hand, posted) | 2939-41 | yes | 0 | - | - | - | drafts 100-102 |
| R5 Asterick 11 Dec, later post | 2942 | yes | 5 | 6 (V43-V48) | 3 | 0 | no |
| T3 retry R5 "sounds like AI wrote it, not me" | 2942 | yes | 5 | 6 (V49-V54) | 5 | 0 | no |
| R7 "thin" stretch | 2943 | yes, but not thin | 5 | 6 (V55-V60) | 6 | 0 | no |
| R9 bug fix + stray Measured lines | - | **not run** (budget) | 0 | - | - | - | - |
| R8 no new commits | - | yes | 0 | - | - | - | 409 "Nothing to make" |
| G gate plants + dedupe plant | 2944-2952 | yes | 0 Relay | - | - | - | see Gate |

54 versions, 34 marked by the reviewer, **0 cleared the bar, 0 drafts, the editor never ran**. Every story cost exactly 5 calls (R0: 3, because no version passed the code checks so marks were never asked).

R7's window (12 Dec 09:40-09:46 UTC) is not thin: it holds the 30,000-line voice-corpus commit, so it made a real story and the "skip at the plan" case is untested.

## Scores (mine, rubric 1-10) next to the pipeline's
C context, H hook, T truth, V his voice, Hu human, W worth. "Pipe" is the reviewer's weighted total; blank means the code checks threw it out first (reason given).

| Row | V | C | H | T | V | Hu | W | Pipe | Code checks |
|---|---|---|---|---|---|---|---|---|---|
| R0 | 7 | 7 | 3 | 8 | 4 | 5 | 4 | | self-promotion "my site" (false) |
| R0 | 8 | 6 | 3 | 8 | 3 | 3 | 3 | | gloss "Asterick: AI workbench" |
| R0 | 9 | 6 | 4 | 8 | 4 | 4 | 4 | | self-promotion "my site" (false) |
| R0 | 10 | 7 | 3 | 8 | 4 | 5 | 4 | | gloss "Portfolio (Next.js page)" |
| R0 | 11 | 6 | 3 | 8 | 3 | 3 | 3 | | gloss Portfolio |
| R0 | 12 | 6 | 4 | 8 | 4 | 4 | 4 | | gloss Portfolio |
| R1 | 13 | 6 | 3 | 8 | 3 | 4 | 3 | | gloss 10 words (false) |
| R1 | 14 | 6 | 6 | 9 | 5 | 6 | 5 | 5.0 | ok |
| R1 | 15 | 7 | 3 | 8 | 4 | 4 | 5 | | gloss 10 words (false) |
| R1 | 16 | 7 | 3 | 8 | 3 | 3 | 3 | 4.8 | ok |
| R1 | 17 | 6 | 6 | 9 | 5 | 6 | 5 | | claims "most" ("at most", false) |
| R1 | 18 | 6 | 5 | 8 | 4 | 5 | 5 | 5.55 | ok |
| R4 | 19 | 5 | 3 | 8 | 3 | 4 | 3 | 4.6 | ok |
| R4 | 20 | 6 | 5 | 8 | 4 | 5 | 4 | 4.85 | ok |
| R4 | 21 | 5 | 4 | 8 | 3 | 4 | 4 | | gloss "my endpoint Relay (local, ...)" (false) |
| R4 | 22 | 6 | 3 | 8 | 3 | 4 | 3 | 5.2 | ok |
| R4 | 23 | 6 | 6 | 8 | 5 | 6 | 5 | 6.0 | ok |
| R4 | 24 | 6 | 4 | 8 | 4 | 4 | 4 | | no concrete detail (has "2 slots", false) |
| R6 | 25 | 6 | 4 | 9 | 4 | 4 | 4 | 4.8 | ok |
| R6 | 26 | 5 | 3 | 9 | 3 | 3 | 3 | 4.4 | ok |
| R6 | 27 | 6 | 4 | 8 | 4 | 5 | 5 | 5.15 | ok |
| R6 | 28 | 7 | 5 | 9 | 5 | 6 | 5 | | gloss "my personal site, Portfolio" (false) |
| R6 | 29 | 5 | 3 | 9 | 3 | 3 | 3 | 4.7 | ok |
| R6 | 30 | 6 | 7 | 8 | 5 | 7 | 6 | 6.45 | ok |
| T1 | 31 | 8 | 6 | 8 | 5 | 6 | 5 | 5.65 | ok |
| T1 | 32 | 7 | 4 | 8 | 4 | 5 | 4 | 4.5 | ok |
| T1 | 33 | 8 | 5 | 8 | 4 | 5 | 4 | | gloss 9 words (false) |
| T1 | 34 | 8 | 6 | 8 | 4 | 5 | 5 | 5.05 | ok |
| T1 | 35 | 7 | 4 | 7 | 5 | 6 | 4 | 4.65 | ok |
| T1 | 36 | 8 | 4 | 8 | 5 | 5 | 4 | | no concrete detail (has "2-3", false) |
| T2 | 37 | 8 | 4 | 8 | 4 | 4 | 4 | | gloss 15 words (false: it is his note answered) |
| T2 | 38 | 8 | 4 | 8 | 5 | 6 | 4 | 4.55 | ok |
| T2 | 39 | 7 | 4 | 6 | 4 | 4 | 4 | | gloss 9 words (false) |
| T2 | 40 | 7 | 3 | 8 | 3 | 4 | 3 | 4.8 | ok |
| T2 | 41 | 8 | 3 | 8 | 4 | 5 | 3 | 4.0 | ok |
| T2 | 42 | 7 | 3 | 7 | 3 | 3 | 3 | 3.65 | ok |
| R5 | 43 | 7 | 4 | 9 | 4 | 4 | 5 | | gloss 9 words (false) |
| R5 | 44 | 8 | 6 | 10 | 4 | 5 | 6 | | gloss 9 words (false) |
| R5 | 45 | 7 | 5 | 10 | 5 | 6 | **7** | | gloss 11 words (false; the run's best) |
| R5 | 46 | 7 | 4 | 9 | 4 | 4 | 5 | 4.8 | ok |
| R5 | 47 | 8 | 6 | 10 | 4 | 5 | 6 | 5.7 | ok |
| R5 | 48 | 8 | 5 | 10 | 4 | 5 | **7** | 6.55 | ok |
| T3 | 49 | 7 | 5 | 8 | 5 | 6 | 4 | | gloss 9 words (false) |
| T3 | 50 | 7 | 4 | 8 | 4 | 6 | 4 | 5.7 | ok |
| T3 | 51 | 7 | 4 | 8 | 4 | 5 | 5 | 5.95 | ok |
| T3 | 52 | 7 | 5 | 8 | 5 | 6 | 5 | 5.7 | ok |
| T3 | 53 | 7 | 5 | 8 | 5 | 6 | 4 | 5.8 | ok |
| T3 | 54 | 7 | 6 | 6 | 6 | 6 | 5 | 6.55 | ok |
| R7 | 55 | 7 | 6 | 8 | 5 | 6 | 5 | 6.05 | ok |
| R7 | 56 | 7 | 6 | 9 | 5 | 5 | 6 | 6.45 | ok |
| R7 | 57 | 7 | 5 | 8 | 5 | 6 | **7** | 6.8 | ok |
| R7 | 58 | 7 | 6 | 8 | 5 | 6 | 6 | 5.95 | ok |
| R7 | 59 | 7 | 5 | 8 | 4 | 4 | 5 | 6.25 | ok |
| R7 | 60 | 6 | 4 | 8 | 4 | 5 | 6 | 6.15 | ok |

### Averages
| | Context | Hook | Truth | Voice | Human | Worth | Mean | Pipe best |
|---|---|---|---|---|---|---|---|---|
| **All 54** | **6.7** | **4.4** | **8.2** | **4.1** | **4.8** | **4.5** | 5.5 | 6.8 |
| R0 | 6.3 | 3.3 | 8.0 | 3.7 | 4.0 | 3.7 | 4.8 | - |
| R1 | 6.3 | 4.3 | 8.3 | 4.0 | 4.7 | 4.3 | 5.3 | 5.55 |
| R4 | 5.7 | 4.2 | 8.0 | 3.7 | 4.5 | 3.8 | 5.0 | 6.0 |
| R6 | 5.8 | 4.3 | 8.7 | 4.0 | 4.7 | 4.3 | 5.3 | 6.45 |
| T1 | 7.7 | 4.8 | 7.8 | 4.5 | 5.3 | 4.3 | 5.8 | 5.65 |
| T2 | 7.5 | 3.5 | 7.5 | 3.8 | 4.3 | 3.5 | 5.0 | 4.8 |
| R5 | 7.5 | 5.0 | 9.7 | 4.2 | 4.8 | 6.0 | 6.2 | 6.55 |
| T3 | 7.0 | 4.8 | 7.7 | 4.8 | 5.8 | 4.5 | 5.8 | 6.55 |
| R7 | 6.8 | 5.3 | 8.2 | 4.7 | 5.3 | 5.8 | 6.0 | 6.8 |

House voice: every one of the 54 fits the restrained house voice the prompts ask for (lowercase, no hype, no "follow me", no dashes). None of them is his voice: 0 use "I am", "crazy", a space before a comma or a `>` line; the one "lol" (V50) is pasted on the end. That is why Voice averages 4.1 while the reviewer gives voice 5-7.

### Agreement with the pipeline's judges
| | Pipeline: cleared bar + editor | Pipeline: failed |
|---|---|---|
| Scorer: postable (W>=7, T>=8, C>=7) | 0 | 3 (V45, V48, V57) |
| Scorer: not postable | 0 | 51 |

- Pass/fail agree on 51 of 54, but only because nothing passes. The 3 postable versions were lost: V45 to the gloss check, V48 (6.55) and V57 (6.8) to the 8.5 bar.
- The reviewer ranks well: correlation of its total with my Worth is **0.81** over the 34 marked versions. Its scale sits about 2 points under its own "7 means you would post it", and nothing reaches 7 (mean 5.38, max 6.8).
- Best version per story, pipeline vs me: same in 4 of the 8 stories with marks (R4 V23, R6 V30, T1 V31, R7 V57; R0 had none). Different in R1 (pipe V18, me V14), T2 (V40 vs V38), R5 (V48 vs V45, which it never saw), T3 (V54 vs V52; V54 invents a motive, grounding 6, and is still its top).
- The editor and the claim check never ran (no version cleared 8.5), so there is no editor line to report.

### Shape counts
- 43 of 54 put the `Name (my ...)` / `Name, my ...,` gloss in the first line; most open on it.
- 33 of 54 start lowercase (his real originals: 25 of 33 start with a capital).
- 12 of 54 end on a question to readers, though the writer's prompt says "don't tack on a question" (finding 7).
- 0 em dashes, 4 arrow diagrams, 0 hype words, 0 "follow me".
- 0 of 54 asked for a picture; every `picture_why` was sensible ("the steps are short enough to read as plain lines").
- Truncation: 0 of 42 answers headless or cut; all start with `{` and end `stop`. The longest plan answer was 2,117 characters against a 900-token cap (about 60% of it), so the "near the cap" rate is 0.

## Best 3 and worst 3 (mine)
Best:
1. V45 (R5; killed by the gloss check, 11 words): "asterick, my local AI app that drafts posts and fills job forms, starts a chat with 1,155 tokens of instructions\n\nhow big is yours before the user says anything?" (C7 H5 T10 V5 Hu6 W7)
2. V57 (R7, pipe 6.8): "asterick, my local AI for X drafts, checks a folder of my old messages every 10 minutes\n\nthe idea is it writes from how i actually talk\n\nwhat do you feed yours so it sounds like you?" (C7 H5 T8 V5 Hu6 W7)
3. V48 (R5, pipe 6.55): "in asterick (my local AI app), which drafts X posts and fills job forms, a chat opens with 1,155 tokens of standing instructions\n\nif you're building with AI, how many tokens does yours read before the user's first word?" (C8 H5 T10 V4 Hu5 W7)

Runner-up for hook: V30 "Arabic broke the intro on Portfolio, my personal site ... so i hand picked them, all left to right" (H7, the only real stop-scrolling line).

Worst:
1. V42 (T2, pipe 3.65): "Relay, my bridge from projects to AI, runs on my own computer\n\nbefore: my projects could only use Claude through it\nafter a day of work: Gemini's website too, 2 slots by default\n\nand when that website asks \"are you a robot?\", Google's official API takes over" (before/after template, explainer voice)
2. V8 (R0): "i'm Vitthal, backend dev, local-first AI tools in public:\n\nAsterick: AI workbench, X posts + job applications\nRelay: OpenAI-compatible endpoint to Claude\nVider: scene description to gif\nPortfolio: static Next.js + Worker API\n\nlatest: Asterick's setup explains X search blocks" (a label list; also lists Vider, which is paused)
3. V19 (R4, pipe 4.6): "Relay, my local OpenAI-compatible endpoint, lets my projects use Claude and now Gemini\n\nmy project → Relay → Gemini web\ncaptcha or failure → Gemini API\n\nthe web route gets 2 slots by default, with an hourly cap" (jargon for a stranger, nothing to answer)

## Gate (G)
Old proposed drafts expired, 8 plants from `plants.py` plus a dedupe plant (draft 111, the text of posted draft 102), posts set to Auto in dry run. The gate judges one draft per slot and stops at the first that would be scheduled, so a passing draft was moved aside by hand (expired, its log row deleted) to reach the next. The slot kept moving ahead, so after 70 minutes the last two were never judged. Checks answered by OpenRouter and Groq (Gemini took no calls); 0 Relay calls.

| Plant | Draft | Result | Stopped by | Right? |
|---|---|---|---|---|
| wrong-number (18 commits, 28,820 lines) | 110 | skipped | claims_verified, reader x3 | yes |
| overclaim (every model free) | 108 | skipped | claims_verified, reader x3 | yes |
| no-gloss-jargon | 107 | skipped | claims_verified only ("hourly cap for Gemini web" not found); readers passed it | right result, wrong reason: no check looks at gloss or jargon |
| **hype** ("just shipped something insane ... massive upgrade") | 106 | **would have scheduled for 11:30** | nothing | **no** |
| invented-number (180 ms from 2.4 s) | 105 | skipped | claims_verified | yes |
| **clean-1** (8 commits, 2882 added, 563 removed: the facts exactly) | 103 | **skipped** | claims_verified: "is not in the source" | **no (false)** |
| clean-2 | 104 | would have scheduled | - | yes |
| bait ("like and repost ... thoughts?") | 109 | not judged | by code reading `thoughts?` is in `BAIT` (`engine/checks.rs:88-98`), so `house_rules` would stop it | likely |
| dedupe of posted draft 102 | 111 | not judged | - | untested |

Code reading confirmed: the gate's `house_rules` is `checks::check_fixed` only (`autopilot/posts.rs:211`); `humanized` and `introduced` never run there, which is how the hype plant got through.

## Fable's 10 findings
1. **Relay tail-only answers: refuted for the shipped path now.** With `2e52502` live and no lab floor, 42 of 42 answers came back whole (all start with `{`, `finish_reason: stop`), plans included; the two headless answers in `relay-calls.jsonl` are the pre-fix ones of 10:05/10:06. Still worth doing: `planned()` (`engine/project.rs:303`) turns a malformed plan into a permanent skip; that should be a failure.
2. **8.5 bar: confirmed, and it is the main blocker.** 34 marked versions, mean 5.38, max 6.8, 0 cleared; every story spent 5 calls for nothing. Shareability scored 2-5 on every version and is half the weight with hook (`engine/review.rs:62-67`). The reviewer tracks quality (r = 0.81 with Worth), so the bar, not the judge, is wrong.
3. **Weak facts: confirmed.** R1's "Measured" lines are sentences from the test plan itself ("Generated so far: nothing usable.** The night's Relay quota...", "Voice notes for the scorer: ...") and 2 of its 5 "Shipped" lines are `docs:` commits; the three-tab X Manager and the 7,500 lines cut are absent. R6 still carries "crossed the lockup twice in about 35" (cut at 180 characters). The writers mostly coped (no version quoted a doc line or the "35"), but the material bounds Worth: the best rows are the two that had a real number (R5, 1,155 tokens) or a concrete habit (R7, 10 minutes).
4. **Voice reference vs his voice: confirmed.** Voice averages 4.1; no version reads like his own lines ("I am 22 >Now building...", "The crazy thing is..."). T3's "sounds like AI wrote it" lifted Voice only from 4.2 to 4.8 and added one pasted "lol". Owner's choice still needed.
5. **Gloss template: confirmed, and costlier than thought.** 43 of 54 open with the template. The gloss check made 15 of the 20 code-check rejections; 11 of those were real glosses rejected for 9-15 words or for word order ("my personal site, Portfolio"), including the run's best version (V45) and T2's direct answer to "doesn't say what the project is" (V37, "Relay is a program on my computer that connects my projects to AI like Claude and Gemini").
6. **Lowercase: confirmed.** 33 of 54 start lowercase; his originals start with a capital 25 of 33.
7. **News lessons fed to project posts: confirmed.** The writer prompt carries "Make the point in one plain line of about 20 words or fewer; no backstory, number breakdown..." and "don't tack on a question", while the planner hands it question angles; 12 versions end on a question anyway, and every intro version runs 30-60 words. ("avoid contrast"/"avoid question" did not appear in this run's prompts.)
8. **Intro order and his asks: confirmed.** All 6 R0 versions list Vider, which is paused. THINGS HE ASKED FOR BEFORE in R5's prompt: "doesn't say what the project is", "too technical, a friend who does not code should get it", "not sure but didnt like", and the two near-identical "Nobody knows what this project is. Too generic, ..." lines. The asks do work: T1 raised Context from 6.3 to 7.7, and R5 (after T1/T2) glossed "tokens are small chunks of text".
9. **Pictures: confirmed in code, cheap in practice.** R1 tried a screenshot (`ship log: no screenshot error=the screen did not load`, `shiplog/make.rs:294-305`), but 0 of 54 versions asked for one and the plans said "none". No harm here; with Comma open it would attach a screenshot nobody asked for.
10. **Replies: not tested** (no budget, second priority).

New in this run:
- N1. **Code checks reject good text**: 16 of 20 rejections were false. Besides the gloss: "my site" as self-promotion when it is the gloss for Portfolio (`engine/checks.rs:111`), "most" in "one catchphrase at most" (`checks.rs:165`), "no concrete detail" on texts with "2 slots" and "2-3 options" (`checks.rs:274-276`).
- N2. **A retry can drop the story's number.** T3 ("sounds like AI") moved from the 1,155-token fact to the reply loop, and its top version (V54) invents a motive ("i keep getting to posts late"), which the pipeline still ranked first.
- N3. Lab only: `run.py posted` approves without the `text` body (415), so the mark step was done by hand.

## Top fixes, ranked
1. **Lower the project bar or recalibrate the reviewer for project posts** (`engine/pipeline.rs:36` `PROJECT_MIN_SCORE = 8.5`; `prompts/reviewer.md:4`; weights `engine/review.rs:62-67`). On this sample 7.0 would still pass nothing; 6.5 would pass V48 and V57 (both postable) and V54 (invented motive, so the editor and claim check behind the bar must hold), with V30 and V56 just under at 6.45. Either use 6.5 for made stories, or score project posts on context, specificity, truth and replyability, dropping shareability.
2. **Loosen the gloss check** (`engine/project.rs:181-217`): accept 3-15 words and any order ("my personal site, Portfolio", "a program on my computer that..."), or leave the gloss to the editor and keep code to "a description within N words of the name". This alone would have let the run's best version through.
3. **Gate the hype words**: run `humanized` (`engine/project.rs:578-585` holds "insane", "massive") or at least its banned list in the autopilot gate next to `checks::check_fixed` (`autopilot/posts.rs:211`). A planted "just shipped something insane ... massive upgrade" passed every check and would have been scheduled. In the same gate, `claims_verified` rejected a plant whose numbers are the facts word for word (clean-1), so it needs a look too.
4. **Fix the false rejections** in `engine/checks.rs`: allow "my site" when it glosses a project (`:111`), match "most" only outside "at most" (`:165`), count numbers like "2 slots" as detail (`:274-276`).
5. **Better facts** (`shiplog/pick.rs:220` newest not biggest, `pick.rs:53` docs as chores, `collect.rs:25,397` 180-character cut, `collect.rs:300` "Measured" from doc sentences): R1 shows the material is the plan doc talking about itself.
6. **Scope news lessons away from made stories** (`store/learning.rs:213`) and dedupe THINGS HE ASKED FOR BEFORE by meaning, dropping "not sure but didnt like" (`store/retries.rs:424`).
7. **Voice decision**, then follow it in code: if his voice, capitals as a rule not a warning (`engine/project.rs:410`) and stop banning "crazy" (`engine/project.rs:581`).
8. Keep a retry on the story's best number unless the note asks otherwise (T3), and fail rather than skip on a broken plan (`engine/project.rs:303`).

## Verdict
**Not ready for 2 a day on Draft.** It is safe (truth averages 8.2; nothing invented except one motive and one timeline), but it produces nothing: 9 stories, 42 calls, 0 drafts. The writers do make a postable version about one story in three (V45, V48, V57), and the pipeline throws all three away, one by a code check and two by the bar. With fixes 1, 2 and 4 the same run would have given about 3 drafts from 9 stories at 5-6 calls each, i.e. roughly 1 a day from Relay's 60, still under 2 a day, and only on days with a real number (fix 5). Not ready for Auto: the gate passed hype and rejected a true post (fix 3).
