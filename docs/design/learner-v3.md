# Learner v3: learn from outcomes, and a reviewer that is measured (2026-12-12)

Built on `feat/learner-v3`. It replaces the parts of `learner-v2.md` named below; the rest of that file (topic selection, skills from corrections) is unchanged and still open. The code map is in the README's Learning section.

## 1. What was wrong

Read from a copy of the live database on 2026-12-12.

1. **Nothing learned reached the writers.** Every rule, lesson and example draft was wrapped as private and stripped from each cloud request. Since the routes went cloud-first, the models that write almost everything never saw one learned line.
2. **His voice and his best posts were not in use.** They sat behind a voice A/B that failed twice on weak judges, so the live prompts were the old ones with five hard-coded posts and "mostly lowercase". His posts start with a capital 42 times in 55.
3. **28 of 34 learning runs ended "waiting"** for ten decisions. Each decision was already reflected on when it was made, so the batch review was the only thing waiting.
4. **13 "boring" and 6 "no context" rejections taught nothing.** They were set aside as "about the topic" and no code used them. He has turned down 8 of 8 "contrast" drafts.
5. **Asterick's own posts counted as his.** A reply autopilot sent was measured as a hand-written post and could become an example of his voice.
6. **Replies had no examples.** An example needed a percentile, a percentile needed a post 48 hours old, and his replies were all younger.
7. **The lessons from numbers mixed his posts with Asterick's**, on raw views, and were rewritten on every run (7 rows for 2 lessons).
8. **The posts gate could not pass.** It asked the editor's rubric for total 8, voice 8, grounding 10 and risk 2. That rubric scored his real posts below drafts 83% of the time.

## 2. What changed

| | Before | Now |
|---|---|---|
| What he taught the writer | stripped from cloud requests | sent while `learning_to_cloud` is on (`guard::learned`); the profile stays private |
| Voice profile, examples, style defaults | candidates until an A/B passed | in use when measured; the A/B, its judges, the frozen eval set and the baseline prompts are deleted |
| Posts measured | his hand-written ones | every post on his account, with who wrote it and whether autopilot sent it (`post_outcomes`) |
| How a post is ranked | views, after 48 h | views and reach (views per 1,000 of the parent's), after 24 h, against his own posts |
| Lessons from numbers | medians of everything, rewritten each run | a feature whose posts stand 20 points apart among his own (6 a side); his record with each draft format; one row per key |
| Lessons from a model | a batch review of 10+ decisions | the study step: pairs of posts and drafts where the better one is known |
| A run with nothing new | "waiting" | "Nothing new since the last run", with no model call |
| The reviewer | a rubric, 0 to 10, never measured | pairwise against known texts, measured on pairs it was not shown the answer to |
| The posts gate | rubric bars nothing cleared | pass/fail checks and the second reader; the reviewer chooses the draft once it clears its bar |

Removed: `engine/eval.rs`, `store/eval.rs`, `server/learning_eval.rs`, `prompts/baseline/`, `prompts/judge.md`, `prompts/learn.md`, the batch review and its cursor (`learning_runs`), the candidate/live states of voice profiles and house rules, the rule-free holdout flag, the learning review inside `asterick bench`.

## 3. Outcomes

`store/outcomes.rs`, run after every read of his profile and at the start of every learning run. Code only.

- **Who wrote it.** `asterick` when a draft, a reply option, a post attempt or an autopilot row points at the post, or when its words match a stored draft he pasted himself; `edited` when he changed that text before sending; `him` otherwise. `autopilot` marks what went out with no click.
- **What it earned.** Views at 2 h and 24 h are the highest reading taken by 3 h and 26 h; the profile is read every few hours, not on the minute. For a reply or a quote, the parent's views and the reach: views per 1,000 of the parent's, counted only under a parent of 1,000 views or more.
- **How that stands.** `pct` and `reach_pct` are percentiles among his own posts of the last 12 months: replies among his replies, posts and quotes together. `standing` is the mean of the two. None of them exists before the post is a day old or while he has fewer than 5 such posts.

Not solved: a handful of early Asterick posts have no stored draft and still count as his. They are lowercase, polished one-liners from 2026-12-10, and they sit in the bottom quarter of "his" posts.

## 4. What is learned from them

All of it is written to `rules`, shown to the writer of the matching kind, and recorded in the ledger with a plain sentence.

1. **Examples.** His top-quartile posts of the kind (same topic first, then newest; one may be older than 90 days), two ordinary ones, and up to two that Asterick wrote and that stand in his bottom quarter, headed "do not write like these".
2. **Lessons from numbers** (`store/lessons.rs`). On the copy: "keep originals to 80 characters or fewer: they stand at 52 of 100 among his posts (n=7) against 22 for the rest (n=11)"; "he turned down 8 of 8 "contrast" drafts, mostly as "boring": avoid that format"; "he turned down 4 of 5 "discovery" drafts"; "his usual reason for turning a draft down is "boring" (13 of 21)". A draft autopilot sent on its own never counts as one he took.
3. **The study step** (`engine/learn.rs`). One call on the `learn` route over up to 4 outcome pairs per kind, 4 decision pairs and 3 rewrite pairs. A lesson must cite two pairs of its own kind and pass `reflect::line_refusal`. On one copy it compared 10 pairs and the one lesson it proposed was dropped by the checks in code, so nothing was added. On another it compared 9 and added "Write replies in under 15 words, keeping them concise and to the point", which matches the numbers. Adding nothing is the intended outcome when nothing is clear.
4. **One decision at a time** (`engine/reflect.rs`), unchanged, except that "boring" and "no context" now count in (2).
5. **The curator** (`Store::tidy_rules`). A scoped line that two decisions showed becomes a standing rule; a line nothing confirmed in 30 days and a learned rule his later decisions went against twice are retired. His own rules and pinned rules are never touched.

## 5. The reviewer

`engine/reviewer.rs`, `store/reviewer.rs`, `prompts/reviewer_pairs.md`, route `judge`.

**One question.** Of these two texts, which is the better post for this account: the one he would rather have under his name and that more people would stop to read. It never gives a text a mark.

**Known texts.** Drafts he took, drafts he turned down (at most 2 from one story, never a duplicate), and posts in the top and bottom quarter of his own. For replies: the replies at either end, his and Asterick's, so autopilot's outcomes join as they arrive.

**A call.** Up to 6 pairs, no text in two of them. Above the pairs the reviewer reads up to 5 known texts of each kind with their outcome, and his record with each draft format ("contrast: he took 0 of 7"), both counted without the texts in the call. It gives a reason in a few words before each pick.

**Asked twice.** Every call is made a second time with the two texts of each pair swapped. An answer counts only when it is the same both times. A pick that follows the position is left out and reported as unsure.

**The measurement.** Each of the newest drafts he took beside up to 6 he turned down, the outcome of both hidden. Right means it preferred the one he took. Trusted means 24 steady pairs or more, 70% or more of them right, measured in the last 21 days. It is measured again weekly, or once 8 more decisions and outcomes are known. His best posts against his weakest, and the same for replies, are measured in the same run and reported beside it. They do not decide: the reviewer is only ever used to choose between drafts.

**Results on copies of the live database (2026-12-12).** 8 drafts he took, 12 he turned down, 4 or 5 posts in each quarter. The judge is the first step of the route, `gemini-3.1-flash-lite`, every time.

| Version | Drafts he took v turned down | His best v weakest posts | Replies |
|---|---|---|---|
| One text in all 12 pairs of a call | 25 of 48 (52%) | 9 of 24 | 2 of 4 |
| No text twice in a call | 7 of 16 (44%) | 2 of 8 | 2 of 4 |
| A reason before each pick, format record | 20 of 32 (63%) | 7 of 16 | 2 of 4 |
| Quotes ranked with posts, pasted drafts told apart | 21 of 32 (66%) | 7 of 12 | 2 of 4 |
| Asked twice, steady answers only | 17 of 23 (74%), 9 unsure | 5 of 10 | 2 of 4 |
| The same, a second run | 17 of 21 (81%), 11 unsure | 7 of 11 | 2 of 3 |
| The same, up to 6 turned-down drafts each | **29 of 36 (81%), 12 unsure** | 6 of 11 | 2 of 4 |

What the numbers say:

- **Which draft he would take: 81% on 36 steady pairs**, above the bar, so on that copy the reviewer is trusted. The live database measures itself after the merge and decides for itself.
- **Which post gets more views: no better than a coin.** 18 of 32 over the last three runs. With 4 posts in a quarter, views set by the parent, the hour and luck, and a few of Asterick's early posts counted as his, nothing here shows the reviewer can predict views. It is reported on every run so that this can change.
- **Why the first version failed.** One text sat in all 12 pairs of its call and lost about 80% of them whatever it was. The bias cancelled itself, which is why the result looked like chance.
- **What does the work.** Mostly his record with each format: he took 0 of 8 "contrast" drafts and 4 of 9 "reaction" ones. The pairs come from 8 taken drafts, so they are not independent, and a third of its answers flip when the texts are swapped. Read 81% as "clearly better than chance", not as a precise rate.
- **Not measured.** A stronger judge. Claude through Relay had reached its daily cap, and Gemini 3.5 Flash its daily quota. `asterick calibrate --db <copy> --judge relay:claude:haiku` measures one on its own.

**Choosing a draft** (`reviewer::pick`). Each new draft meets 3 drafts he took and 3 he turned down, one per call and never twice in a call. Each call also carries 3 pairs whose answer is known; a call that gets fewer than 2 of them right is not counted. The draft's standing is the share it beat, kept in `drafts.reviewer`. `pick` returns the best draft if it beat 75% over at least 4 steady answers. On a copy with 4 drafts waiting it chose one ("beat 2 of 2 drafts you turned down, beat 3 of 3 drafts you took") and left two at 0.33 and 0.00.

**Not built.** A draft is not yet compared with drafts autopilot sent and how they did. Those outcomes are known texts already (top and bottom quarter); adding them to what a draft faces is the next step once there are ten.

## 6. The posts gate

His rule is no clicks. The gate is what runs before Comma schedules a post on X at least 60 minutes ahead.

| | Interim (until a measurement passes) | Full (while the reviewer is trusted) |
|---|---|---|
| Pass/fail checks | house rules, no copied wording, one per story, fresh, source understood | the same |
| Grounding | the source read again, every claim backed by it | the same |
| Risk | a second model that did not write it: unsupported, would a stranger mute it, could it embarrass him | the same |
| Which draft | the newest that passes | the reviewer's pick, or none |
| A day | `interim_per_day = 1` | `per_day = 2` |
| Decides nothing | the editor's marks out of ten | the editor's marks out of ten |

`asterick.toml`, `[autopilot.posts]`: removed `min_score`, `min_voice`, `min_grounding`, `max_risk`; added `interim_per_day = 1`; `per_day` 3 to 2. `[routing]` gains `judge`. `[providers.privacy]` is unchanged in value; its comment now says what `learning_to_cloud` covers.

Why 1 and then 2: his median for a model-written original is 4 views against 68 for his own, each further post by one author is ranked lower, and a mute costs far more than a like earns. One a day keeps the rule and bounds the cost while outcomes are collected. Two is the second step of the ramp in `learner-v2.md` 5.2.

## 7. API for the pages

| Field | Where | Meaning |
|---|---|---|
| `summary` | each row of `GET /api/learning/ledger` | the change in one plain sentence, always filled |
| `last.summary`, `run.step`, `pending` | `GET /api/learning/sync` | what the last run did; what the running one is doing; outcomes and decisions not yet compared |
| `voice`, `medians`, `sync`, `reviewer` | `GET /api/learning/overview` | everything "is it learning?" needs in one call |
| `medians[]`: `who` (`him`, `asterick`, `autopilot`), `kind`, `posts`, `median_views`, `median_standing` | `GET /api/learning/outcomes`, and the overview | his posts against Asterick's, per kind |
| `posts[]`: `writer`, `autopilot`, `kind`, `text`, `views_2h`, `views_24h`, `views`, `parent_handle`, `parent_text`, `parent_views`, `reach`, `pct`, `reach_pct`, `standing` | `GET /api/learning/outcomes` | every measured post, newest first, 100 at most |
| `ready`, `detail`, `bar`, `min_pairs`, `runs[]` (`at`, `judge`, `pairs`, `correct`, `accuracy`, `trusted`, `detail.sets[]`) | `GET /api/learning/reviewer` | whether the reviewer decides, why in words, and its measurements |
| (202) | `POST /api/learning/reviewer/measure` | queues a measurement; the result is a ledger row |
| `posts_gate`: `mode` (`interim` or `full`), `detail` | `GET /api/autopilot` | the gate in force, in words |
| `reviewer`: `score`, `beat`, `of`, `lines[]`, `judged_at` | each draft of `GET /api/drafts` | the draft's standing; null until compared |
| a `reviewer` check | `checks` of an autopilot log row | the line `pick` gave for the draft it chose |

Unchanged: `drafts.score` and `drafts.scores` (the editor's rubric, `scores.risk` included). They order a story's drafts and carry the fix; nothing reads them to decide what goes out.

## 8. Against `x-pages.md` section 6

| Asked | Built |
|---|---|
| `Store::reviewer_calibration() -> Calibration { ready, detail }` | the same |
| `pick(model, store, drafts) -> Result<Option<(DraftId, String)>, ReviewError>` | the same, in `engine::reviewer`, with its own error type `ReviewerError` (adding variants to `ReviewError` would have changed `pipeline.rs`) |
| the model called inline | yes; `pick` labels it `Purpose::Judge` and awaits it, no task is spawned |
| `trace::begin(Kind::Review)` inside the reviewer | not done: `trace` does not exist on this branch. Wrap the `reviewer::pick` call in `posts::tick`; the line for the step is the `String` it returns, and each judged draft's `lines` are in `drafts.reviewer` |
| `interim_per_day`, `per_day` | the same names |
| `rested`, `hold_minutes`, the 30-minute hold | not done here; it is the pages' check |
| order among passing drafts: newest first | yes, in interim mode |
| migration | `0028_learner_v3.sql`; `migrations.rs` lists it straight after 0026 and says where 0027 goes |

## 9. Open

- Reply targets by velocity and earliness, the first-hour follow-up and the other ranked changes of `x-manager-advice-fable.md` are not part of the learner.
- The reviewer does not choose among reply options. Autopilot sends the first option that passes its checks.
- `learner-v2.md` sections 3 (topic selection) and 2.6 (skills from corrections) are not built.
- `reply::suggest` and `reply::suggest_for_candidate` keep an unused `_handle` argument so that callers on `main` compile after the merge. Drop it then.
