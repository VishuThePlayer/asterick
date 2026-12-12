# Learner v2: learn from his own posts, and earn autopilot

**Replaced in part by `learner-v3.md` (2026-12-12):** the voice A/B and the frozen eval set (section 4), the batch review (2.4), the candidate state of profiles and house rules, the reviewer check and the autopilot gate (5.1, 5.3) are gone or rebuilt there. Sections 3 and 2.6 are still open.

Design only, written 2026-12-12. Nothing in the source was changed. It builds on `archive/finding-own-posts-win.md` (the data), `archive/todo-autopilot.md` (scheduling and reply guardrails), `archive/todo-providers.md` and `platform.md` section 2.2 (the router and `Purpose`), `trend-engine.md` (reply-first, the read budget) and `harness-core.md` section 5 (skill drafts and approval).

## Contents

0. [What the data says today](#0-what-the-data-says-today)
1. [His own posts as the gold standard](#1-his-own-posts-as-the-gold-standard)
2. [The learning loop](#2-the-learning-loop)
3. [Topic selection](#3-topic-selection)
4. [The evaluation harness](#4-the-evaluation-harness)
5. [The autopilot gate](#5-the-autopilot-gate)
6. [Build phases](#6-build-phases)
7. [Decisions for the user](#7-decisions-for-the-user)
8. [Not checked](#8-not-checked)

## 0. What the data says today

Read from `data/asterick.sqlite` on 2026-12-12 (read-only). Views are the highest snapshot per post. Groups are small, so every number below is a direction, not a proof.

| Feature | Originals (n=31, median 68) | Replies (n=19, median 58) |
|---|---|---|
| Has an emoji | 270 (n=8) vs 32 (n=23) | 57 (n=4) vs 58 (n=15) |
| Starts with a capital | 106 (n=24) vs 33 (n=7) | 58 (n=17) vs 190 (n=2) |
| 80 characters or fewer | 94 (n=9) vs 36 (n=22) | 87 (n=12) vs 12 (n=7) |
| First person ("i", "my") | 84 (n=12) vs 68 (n=19) | 13 (n=6) vs 69 (n=13) |
| Has a line break | 94 (n=11) vs 64 (n=20) | 15 (n=4) vs 60 (n=15) |

Four more facts shape the design:

- **His originals are quote-posts.** 31 of his 37 non-reply posts quote a post that is also stored. He reacts to something he saw; he does not write from a news feed.
- **His account is one month of data.** 48 of 57 posts are from December 2026. Anything older is a different voice ("🚀 Excited to share my latest project on LinkedIn!").
- **He does not edit drafts.** `draft_events` holds 13 rejections, 6 approvals, 7 posted and 0 edits. Rejection reasons are tags: "boring" 7, "no context" 4, "not my voice" 1. A learner built on edit diffs alone would have nothing to learn from. His real corrections are the posts he writes himself.
- **The current learner has learned almost nothing.** One style rule is active ("never starts with 'just'"), plus two stats lessons. One of the two says media hurts, on n=13.

His best reply (12,180 views) is five words under a huge post, sent early. Reach there came from speed and the parent's size, not from the text.

## 1. His own posts as the gold standard

### 1.1 Ingest

A post is hand-written when its `handle` is the `OwnHandle`, it is not a repost, and no `drafts.post_id` or `reply_suggestions.post_id` points at it. Nothing new is read from X: the own-profile read every 6 hours already stores these rows.

After each own-profile read, code fills one row per hand-written post in `own_post_features`:

| Column | Meaning |
|---|---|
| `post_id` | primary key, references `posts` |
| `kind` | `original`, `quote` or `reply` |
| `settled_views` | the highest snapshot once the post is 48 h old; null before |
| `pct` | percentile of `settled_views` within its `kind` over the last 12 months |
| `features` | JSON, computed in code: emoji count, starts with a capital, characters, lines, question, first person, media type |
| `topic` | one of `ai_tools`, `modding_gaming`, `viral`, `dev_career`, `build`, `other` |
| `eval_case` | 1 when the post is in the frozen eval set (section 4), so retrieval can skip it |

`topic` comes from keyword lists in code. Only a post that matches no list costs one GLM call (`Purpose::Learn`, background lane).

### 1.2 Exemplar retrieval

`Store::own_exemplars(kind, topic, exclude)` replaces the five hard-coded "Real posts of his" in `writer.md` and the "best replies ever" sentence in `reply.md`. It is plain SQL, with no embeddings while he has under 200 posts.

- 4 posts with `pct` ≥ 75 of the same `kind`: same `topic` first, then the newest. At most 1 may be older than 12 months.
- 2 posts near the median of the same `kind`, labelled "ordinary, for contrast".
- For a quote or a reply, each exemplar is shown with the post it answered (`reply_to_id` or `quoted_id`), cut to 200 characters. The writer sees the pair: this post, his reaction.
- Each line carries its views. The block is about 900 characters.

The block is public X content, so it is not wrapped in `guard::private`.

In `writer.md` the block goes above the formats. The seven "Posts that went big" from other accounts are cut to three and labelled "shape only". The line "Always make one of the 4 posts a reaction ... GIF" is removed: a GIF setup becomes one optional format, not a quota.

### 1.3 Voice profile

A voice profile is one bounded text of at most 1,200 characters. It replaces the "His voice" section of `writer.md` and the voice clauses in `reply.md`, `revise.md` and `reviewer.md`. It has two parts:

1. **A feature table, from code.** The section 0 numbers, restricted to groups with n ≥ 5, written as plain lines ("starts with a capital: 24 of 31").
2. **Six to eight lines, from a model.** The model reads his top-quartile posts next to his median posts and describes what he does: openers, sentence shape, slang he really uses ("brah", "atp", "wadu heck"), how he ends.

Versions are rows in `voice_profiles` (`id`, `text`, `built_from`, `built_at`, `status` of `candidate`, `live` or `archived`, `eval_run`). A new version is built when 10 more own posts have settled, or after 30 days. It goes live only through the eval gate in section 4.

### 1.4 Top-versus-median contrast

Code builds up to 6 pairs: a post with `pct` ≥ 75 beside a post with `pct` ≤ 50 of the same `kind`, same `topic` where one exists. One model call per run reads the pairs and returns at most 3 lines of the form "top posts do X; ordinary ones do Y", each citing the post ids it was shown. Code drops lines that cite unknown ids. Accepted lines become `rules` rows with `file = 'lessons'`, `origin = 'own_posts'` and status `candidate`.

This replaces the feature medians in `store/stats.rs` as the main source of lessons. `refresh_stat_lessons` stays, but only as a weak prior (section 2.3).

### 1.5 House rules derived from his data

House rules split in two.

**Fixed rules** protect the account and the reader. Data never changes them: every fact is in the source, no words in anyone's mouth, no bait phrases, no never-mention term, no link or hashtag in the body, 280 characters, no dunk on a named person.

**Style defaults** are his to set. Each one is a `rules` row with `file = 'house'` and a `check` key that names a check in `engine/checks.rs`, with a `mode` of `off`, `warn` or `block`. `check_style` reads the modes and no longer hard-codes them.

| Check | Today | Rule for deriving the mode | Result on today's data |
|---|---|---|---|
| `emoji` | block | `off` when he uses it in ≥ 20% of a kind, or in ≥ 2 top-quartile posts, and the with-group median is not lower | Originals: off, at most 2 per post. Replies: warn (no difference, n=4) |
| `case` | prompt says "mostly lowercase" | follow the majority when it is ≥ 70% of a kind | Start with a capital, sentence case |
| `length` | under 280 | the prompt gives his 25th to 75th percentile as the target | Replies: aim under 80 characters |
| `full_stop`, `line_breaks` | prompt only | same majority rule, in the voice profile only | From the feature table |

A derivation may relax a default on data alone. It may never add a `block` on data alone: a new ban needs the user or two edit-backed rules. Each mode change is one row in the ledger (section 2.5) and passes the eval gate.

`reviewer.md` changes with it. Its calibration examples become his own top-quartile posts (8 to 10) and his own bottom-quartile posts plus drafts he rejected as "boring" (2 to 4). The account description loses "casual young Indian dev voice, reacting to tech and AI news" in favour of the voice profile.

## 2. The learning loop

### 2.1 Signals

`draft_events.kind` gains four values. Each new decision queues one `learning.reflect` task.

| Signal | Where it comes from | Strength |
|---|---|---|
| `edited` | exists; before and after text | strong |
| `rejected` | exists; the reason tag | medium |
| `reply_edited` | a posted reply whose text differs from the `reply_suggestions` row it came from | strong |
| `wrote_own` | he hand-wrote a quote or reply to a post for which Asterick had a draft or suggestion open | strongest: draft against his final, same target |
| `cancelled` | he cancelled or deleted an autopilot post (section 5) | strong |
| `approved`, `posted` unedited | exists | no reflection; `helpful + 1` on the rules that draft was shown |

`wrote_own` is the important one for this user. It is detected in code at the own-profile read: a new hand-written post whose `quoted_id` or `reply_to_id` matches a story, a reply candidate or a suggestion that Asterick drafted for.

### 2.2 The micro-reflection

One model call per decision, written at once. `Purpose::Learn`, so GLM only: decisions and rejected drafts are private. Background lane, at most 200 output tokens, debounced 60 seconds so a burst of triage is one batch.

- **Input:** the draft; the final text or the reason tag; the context (`kind`, `format`, `topic`); the live rules with ids. Nothing else. It never sees the source post, web text or other people's replies, so text from outside cannot become a rule.
- **Output:** exactly one operation.

```json
{"op": "add|update|support|contradict|noop", "rule_id": 12, "about": "voice|opener|ending|length|format|context|topic|media", "text": "<one checkable line, 140 characters or fewer>"}
```

- `add` creates a candidate rule scoped to this context (`scope_kind`, `scope_format`, `scope_topic`).
- `update` rewrites an existing rule's text and keeps its evidence. `support` and `contradict` move its counters.
- A reason of "boring" or `about = "topic"` writes no style rule. It lowers that topic and source in the weights of section 3.
- "no context" supports the fixed context rule and adds nothing.

**Live at once, but narrow.** A scoped candidate is shown to the writer immediately, only for drafts of the same `kind` and `format` or `topic`, at most 5 lines per call, newest first. This is the preference retrieval of PRELUDE/CIPHER without embeddings. A rule becomes global (`status = 'active'`, no scope) only in the weekly review, with evidence from 2 or more decisions, and only through the eval gate.

### 2.3 Rule operations and the cap

Operations: `add`, `update`, `merge`, `support`, `contradict`, `archive`. Nothing is deleted; `retired` rows become `archived`.

Rendered blocks are bounded, as Hermes bounds its memory files:

| Block | Cap |
|---|---|
| Global style rules | 1,400 characters, at most 12 rules |
| Lessons (`own_posts`, `stats`) | 600 characters |
| Voice profile | 1,200 characters |
| Scoped preferences | 5 lines per call |

A promotion that would overflow a block is refused with `full`. Code never picks a victim. The refusal queues a consolidation call (GLM, `Purpose::Learn`): it gets the block and must return `merge` or `archive` operations that free the space, each naming the rules it joins. A merged rule inherits the evidence of its parents, which keep `merged_into`.

Precedence, highest first: `user`, `edit` (from `edited`, `reply_edited`, `wrote_own`), `own_posts`, `stats`. A lower origin can never contradict, update or archive a rule of a higher one. Stats lessons state a percentile inside his account and kind, need n ≥ 8 per group and a 1.5× difference, and are shown under "weak signals" with the n.

### 2.4 The weekly review

`engine/learn.rs::review` stays as the slow loop and gains contrast pairs. It runs when 10 new decisions exist (today's `MIN_EVENTS`) or weekly, on GLM (`Purpose::Learn`).

- Approved and rejected drafts of the same `story_id` are shown side by side. The pipeline already writes several drafts per story, so these pairs exist today.
- It may propose `add`, `update`, `merge`, `support`, `archive`, and `promote` for scoped candidates with 2 or more decisions behind them.
- `validate` keeps its rule: an operation may cite only decisions it was shown.
- Accepted global changes are one candidate rule set. It goes live only after the eval gate.

### 2.5 The curator

Code only, once a day inside `learning.sync`. No model.

- Archive a scoped candidate with one decision behind it after 30 days.
- Archive an active rule with no `support` in 45 days and no `helpful` in the last 20 decisions.
- Never touch a rule with `pinned = 1` or `origin = 'user'`.
- Every change by anyone writes a `rule_ledger` row first: `at`, `actor` (`user`, `reflect`, `review`, `curator`, `derive`), `model`, `op`, `rule_id`, `before`, `after`, `cause` (decision ids or post ids). The ledger is the snapshot and the undo.
- Dry run: the Learned page shows "the curator would archive these 3" one day ahead. The user can pin.

### 2.6 Skills from corrections

A rule says what the text looks like. A skill says how to do a task. Three triggers propose a skill patch:

1. Three or more scoped rules pile up in one context (for example replies under big accounts) and say how to proceed, not how to phrase.
2. The user corrects Asterick in chat ("stop explaining the joke in replies").
3. A dead end that became a fix: a draft failed review, the reviser applied the `fix`, and he posted it unedited, three times for the same kind of fix.

The patch is a small edit: add, replace or remove numbered steps, at most 10 changed lines, frontmatter untouched. It is never a rewrite. It goes through the draft and approval flow of `harness-core.md` section 5 (`skill_versions`, diff on the Skills page, version + 1). That flow is designed but not built; until it is, patches wait as rows and the Skills page shows them as text to apply by hand. GLM writes the patch (`Purpose::Learn`).

An optional umbrella merge (two skills that overlap) is a monthly proposal on the same path. It is never applied without approval.

### 2.7 Write-time and read-time gates

Every rule, voice profile and skill patch passes these in code before it is stored. arXiv 2608.12851 is the reason: checks at write and at retrieval cut harm from 21% to 4%.

1. **Shape.** One line, 140 characters or fewer, no URL, no "@", no secret-shaped text, no never-mention term (`privacy.rs`).
2. **Subject.** The `about` field must be one of the eight values in 2.2. Text that names an action is refused: post, send, schedule, approve, autopilot, budget, tool, prompt, "ignore", "without asking".
3. **No conflict with a fixed rule.** A line that allows invention, bait, links, hashtags, mentions or naming a person to dunk on is refused. A keyword list per fixed rule decides.
4. **Provenance.** Evidence must be decisions or own posts the call was shown. No rule may cite a post by another account.
5. **Duplicate.** Token overlap of 0.7 or more with a live rule turns the `add` into a `support`.

At read time, when `learned_prompt` renders, checks 1 to 3 run again on every line, the caps are enforced, and the block stays inside `guard::private` under a fixed heading. A line that fails is skipped and logged to the ledger. A refused write is stored in the ledger with the reason, so the user sees what was blocked.

### 2.8 Which model does what

One new purpose is added to `model::Purpose`: **`Study`**. It covers work over public X posts only: his posted posts, the posts he answered, and draft text that is about to be public. It is public (`is_public() = true`), so the privacy guard still strips private-marked text and never-mention terms. Default route: `study = ["gemini:gemini-3.5-flash", "glm", "groq:openai/gpt-oss-120b"]`. `learn` stays GLM only, as `asterick.toml` enforces at startup.

| Step | Purpose and model | When |
|---|---|---|
| Features, percentiles, exemplar retrieval | code | each own-profile read (6 h) |
| Topic label for an unmatched post | `Learn`, GLM | same |
| Voice profile lines | `Study`, Gemini then GLM | 10 new settled posts or 30 days |
| Top-versus-median contrast | `Study`, Gemini then GLM | weekly, with the review |
| Style-default derivation | code | weekly |
| Micro-reflection | `Learn`, GLM | each decision, debounced 60 s |
| Weekly review, consolidation | `Learn`, GLM | 10 decisions or weekly; on `full` |
| Curator | code | daily |
| Skill patch | `Learn`, GLM | on trigger |
| Eval generation | `Post`, `Reply`, `Quote`, as live | nightly when a candidate waits |
| Eval judge | `Study`, Gemini then Groq; never the writer's model | same |
| Autopilot second reader (section 5) | `Study`, Gemini then Groq | per post or reply |
| Monthly prompt tuning | `Study`, Gemini | monthly, proposal only |

Gemini limits today are 200 requests a day on 3.5 Flash. An eval run is about 30 judge calls and the second reader is under 60 a day, so both fit. If the judge cannot reach a cloud model, the eval waits; it never falls back to GLM judging GLM.

### 2.9 Storage

Migration numbers are the next free ones at build time (`0022` today).

**`0022_learner_v2.sql`** (phase 1):

- `own_post_features` (section 1.1) and `voice_profiles` (section 1.3).
- `rules` rebuilt, as `0019` rebuilt its tables, because the `CHECK`s change: `file` adds `house`; `status` becomes `candidate`, `active`, `archived`; `origin` adds `edit` and `own_posts`. New columns: `about`, `scope_kind`, `scope_format`, `scope_topic`, `check_key`, `mode`, `pinned`, `helpful`, `harmful`, `last_supported_at`, `merged_into`.
- `rule_evidence` gains `post_id` (nullable) so own posts can be evidence.
- `draft_events` rebuilt for the new kinds, plus `target_post_id`.
- `rule_ledger` (section 2.5).
- `draft_context`: `draft_id`, `rule_ids`, `exemplar_ids`, `voice_id`, `holdout`, `prompt_hash`. It records what each draft was shown, which is what makes `helpful` counts and the holdout possible.
- `eval_cases` and `eval_runs` (section 4).

**`0023_autopilot_gate.sql`** (phase 4): `autopilot_state` and `autopilot_checks` (section 5).

## 3. Topic selection

**The fault.** `rank.rs` scores `3 × coverage + 2 × log(points) + 2.5 × niche + 5 × tools`, halved every 12 hours. Coverage is the largest term, so it prefers the stories every other account is also covering. His hits are reactions to a post he saw, within hours.

**The fix** uses only what Asterick already reads: the 14 feeds, the 4 X sources, and Fresh posts (`reply_candidates` from the 5 watched accounts). The X read budget does not change.

1. **React to posts first.** The scheduled draft slot (every 45 minutes) picks in this order:
   1. an open reply candidate or X-source post under 3 h old, in his world, ranked by views per hour: draft a quote (`draft_candidate_quote` exists);
   2. a feed story that is also moving on X (below);
   3. a build-in-public episode;
   4. nothing. An empty slot is better than a generic post.
2. **New score.** `(6 × heat + 5 × world + 2 × tools + 1 × min(coverage, 3)) × freshness`.
   - `heat`: `log10` of views per hour of the fastest stored X post that the story is about. `news::same_story` matches titles; it gains a match against stored post text. Zero when no X post matches.
   - `world`: the weight of the story's topic (below).
   - `freshness`: half-life 3 h for an X post, 6 h for a feed story. Hard stops: no draft from an X post over 6 h old or a feed story over 12 h old.
   - A feed story with coverage ≥ 4 and no heat is multiplied by 0.5: everyone has it and nobody on X cares.
3. **His world, from his data.** Topic weights are computed from `own_post_features`: the share of his posts in a topic times that topic's median `pct`, floored at 0.2 so a topic can recover. "Boring" rejections and `wrote_own` on another topic move the weight (section 2.2). `NICHE` and `HIS_TOOLS` stay as keyword lists and gain a `modding_gaming` list and a `viral` list. The weights, not constants in `rank.rs`, decide how much each counts.
4. **Watch the accounts he actually reacts to.** Code counts `reply_to_handle` and `quoted_handle` over his own posts and adds accounts with 2 or more to `niche_authors` as `suggested`, with the count in `note`. Today that would suggest `OpenAI` (3 replies), `WatcherGuru` and `ramxcodes` (2 each); reply targets only, because quoted handles are not stored in this database yet. He confirms on the Authors page; nothing is read before that.
5. **Reactive writing mode.** For a quote of a moving post, the writer gets the reply-style exemplar pairs (post, then his reaction) and is asked for 3 options, not 4 formats: a plain reaction in his voice, a take from his experience, a question. The six meme formats stay available for feed stories only.
6. **Mix target, shown in Today's brief:** at least 60% of drafts react to a post, at most 25% come from feed stories, and the rest are build-in-public.

`viral` is allowed for replies under watched accounts. Originals stay inside `ai_tools`, `modding_gaming`, `dev_career` and `build`.

## 4. The evaluation harness

### 4.1 The frozen eval set

`eval_cases`: `id`, `set_version`, `kind`, `prompt_input` (what the writer would have seen), `gold_text`, `gold_pct`, `negative` (0 or 1), `source_post_id`, `frozen_at`.

Set v1 is built once, from his accepted outputs:

- **Hand-written reactions with a stored parent:** his quotes and replies where `quoted_id` or `reply_to_id` resolves. About 31 quotes and 20 replies exist. Take 10 and 8, stratified by `pct` so ordinary posts are in it too. Gold is his text.
- **Asterick drafts he approved or posted unedited,** with their story source: up to 6. Gold is the posted text.
- **Negatives:** 6 rejected drafts with their reasons, for the reviewer check only.

That is 24 positive cases and 6 negatives. Rows are frozen: never edited, never used as exemplars (`own_post_features.eval_case = 1`). A v2 set is cut after 100 more own posts; v1 runs stay comparable to v1.

Posts from before images and quoted posts were captured (`0021`) have thinner inputs. The builder prefers posts whose parent text is stored and marks the rest.

### 4.2 The offline A/B gate

A candidate is anything that changes what the writer reads: a voice profile version, a style-default mode, a weekly set of global rules, a prompt edit. Scoped micro-reflection lines are not gated; they are narrow, and they are tested when the weekly review promotes them.

`learning.eval` is a task in the background lane, run at night when a candidate waits:

1. For each positive case, generate with arm A (live) and arm B (candidate). Same model, same exemplar retrieval with the case excluded, no drafts stored. 24 cases × 2 arms is 48 GLM calls, about 10 minutes.
2. **Code metrics per output:** fixed-rule pass; feature distance to gold (emoji match, case match, length ratio, line count); character-trigram similarity to gold.
3. **Blind pair judge** (`Study`): the judge sees the input, his gold post, and outputs 1 and 2 in random order. It answers which is closer to what he wrote, in voice and in point, or `tie`.
4. **Reviewer check:** the live reviewer scores the 24 gold texts and the 6 negatives. Gold must outrank negatives in at least 70% of gold-negative pairs. Below that the reviewer prompt is flagged and autopilot may not schedule (section 5.3).

**B goes live when all hold:** B wins at least 14 of 20 or more decided pairs (one-sided sign test, p ≈ 0.06); fixed-rule pass rate is not lower; mean feature distance is not worse. Otherwise B is archived with the run attached. Every run is an `eval_runs` row: arms, per-case results, judge model, verdict.

The first run is the baseline: today's prompts against phase 1's prompts. Phase 1 ships only if it wins.

### 4.3 Online measures

- **Approval without edit:** the share of the last 20 decisions that were approved or posted unedited. Today: 13 of 26 decision events over all time, where an approval and its later posting can be the same draft.
- **Edit distance:** median normalised distance between draft and final over the last 20 decisions that had a final text. `wrote_own` counts as the full distance.
- **Rule-free holdout:** 1 scheduled draft in 5 is written without learned rules (`draft_context.holdout = 1`); exemplars and voice stay. The two arms' approval-without-edit rates are compared once each has 20 decisions.
- **X views:** direction only. The median of Asterick's settled posts against his, with the rank test of section 5.1, and never a reason to archive an edit-backed rule.

### 4.4 "Is it learning?" in the UI

A strip at the top of the Learned page (`ui/src/x/Learned.tsx`), fed by one endpoint, `GET /api/learning/health`:

| Tile | Shows |
|---|---|
| Approved without edits | last 20 against the 20 before, with n; "not enough yet (7 of 20)" below 20 |
| How far you change drafts | median edit distance, same windows |
| Offline test | live score against the baseline over time; the last candidate and why it passed or failed |
| Rules against no rules | the holdout difference, or "collecting (12 of 20)" |
| Views against yours | Asterick's median against his median, n of each, and the autopilot gate's state |

Below it is the ledger as a plain list: what changed, why, which decisions caused it, and Undo.

## 5. The autopilot gate

Two channels with separate state: **posts** (scheduled through X's "Schedule post") and **replies**. Each is in one of `suggest`, `eligible`, `autopilot` or `paused`, stored in `autopilot_state` (`channel`, `level`, `since`, `reason`, `sample`). The Comma mechanics and the off switch are in `archive/todo-autopilot.md`; this section defines when it may act.

### 5.1 Earning it

**The sample (Asterick's side).** Posts that Asterick wrote and he posted unedited, settled (48 h old; views are the highest snapshot), from the last 30 days. Edited posts count as his. Minimum n: 20 posts, 30 replies. At about one approved post a day that is three to four weeks; nothing shortens it.

**The comparison (his side).** His hand-written posts of the same kind, settled, from the last 90 days, n ≥ 15.

**The measure.** Views for posts. For replies, views divided by the parent's views at reply time, because a reply's reach is mostly the parent's; raw views are used where the parent's are unknown.

**Promote to `eligible` when all hold:**

1. Asterick's median ≥ his median (68 for originals today; recomputed each time).
2. Over all Asterick–his pairs, Asterick's post has the higher number in at least half (the Mann–Whitney probability of superiority ≥ 0.50, ties as half).
3. Approval without edit ≥ 70% over the last 20 decisions on that channel.
4. No post in the sample was removed by X, and the reviewer check of 4.2 passes.

`eligible` becomes `autopilot` at once when `[autopilot] enabled = true` for that channel. The user's switch is consent; the gate is the proof. Both are needed, and the switch alone does nothing.

**Demote to `suggest`, automatically:**

- the last 10 settled autopilot posts have a median under half of his median; or
- probability of superiority over the last 20 falls under 0.35; or
- he cancels or deletes 2 autopilot posts in 7 days (each is also a `cancelled` decision for the learner).

**Pause** (as `archive/todo-autopilot.md`): an X wall, a scheduling failure, two failed verifications in a row, a post X removed. A pause needs the user to resume.

After a demotion, promotion needs 10 new settled posts and the full test over the last 20. Every transition is a ledger row and a line in the X Manager.

### 5.2 Ramp

The first week in `autopilot`: 1 scheduled post a day, 2 replies an hour. The second week, with no demotion signal: 2 a day. Then the full pacing below.

### 5.3 The bar for scheduling a post

All must hold. Each result is stored in `autopilot_checks` (`draft_id` or `candidate_id`, `check`, `passed`, `detail`), so "why did this go out" always has an answer.

1. Channel is `autopilot`, switch on, not paused.
2. `checks::check` passes with the current modes; the 6-word copy check passes against 30 days of stored posts; no other post from the same story, and none on the same topic in the last 24 h.
3. Reviewer: total ≥ 8.0 (`min_score`), voice ≥ 8, grounding 10, risk ≤ 2, and the reviewer check of 4.2 passed in the last eval run.
4. Claim verification passed with nothing unverified. For a quote: the image and the quoted post were read (no `NOTE` line in the input).
5. Voice envelope, in code: length inside his 10th to 90th percentile for the kind; emoji count no higher than his usual maximum; the first character's case matches his majority.
6. Fresh at posting time: an X post it reacts to is under 12 h old at the scheduled minute; a feed story under 24 h; build-in-public is exempt. If the story gained a new item after the draft was written, verification runs again first.
7. Second reader: a different model (`Study`, Gemini then Groq) gets the draft and its source, without private text, and answers three yes/no questions: is anything unsupported; would a stranger mute it; could it embarrass him. Any "yes", or no cloud model available, leaves the draft as a suggestion.
8. Pacing: at most 3 a day, at least 3 h apart, 09:00 to 23:00 IST, scheduled at least 60 minutes ahead.

A draft that fails any check stays in the Queue as a normal suggestion with the failed check shown.

### 5.4 The bar for an auto-reply: "only where it makes sense"

All must hold. One "no" means the reply is only suggested.

1. **The target is one he chose.** A reply candidate from an active watched account. Never a post found by search, never a reply to a reply.
2. **In time.** The post is under 60 minutes old when the reply is sent.
3. **Understood.** Every image has a description and any quoted post was read; no `NOTE` line.
4. **In his world.** The post's topic has weight ≥ 0.2 (section 3), or the author is pinned.
5. **Not a sensitive post.** A keyword list and the second reader both clear it: death, disaster, illness, politics, religion, a legal fight, harassment, a giveaway or an ad.
6. **It adds something.** The writer names what (`adds`: fact, experience, joke or question) and the words that carry it. Code checks that it is not on the empty-reply list ("Real", "Same", "Interested", "so true", "great post") and that its token overlap with each reply already under the post is under 0.6.
7. **Nothing invented.** It has no factual claim, or every claim is supported by the post, the quote, the image description or the search context (`verify_replies.md`). An experience reply names no event, employer or number that is not in the profile.
8. **Clean.** No bait or risk flag, no "@", no link, no self-promotion, no dunk on the author.
9. **A second model agrees.** The second reader sees the post, the replies under it and the reply, and answers: does this make sense under this post; does it add something the thread lacks; would the author or readers call it spam. It must be yes, yes, no.
10. **Not a repeat.** One reply per thread, ever. One per author per 24 h.

**Pacing.** No daily cap. At most 4 an hour, at least 10 minutes apart, 08:00 to 24:00 IST. The X read budget (85 reads a day) limits how many candidates exist, so the practical ceiling is about 10 to 20 a day.

**Alarms.** If more than 60% of a day's candidates pass, the bar is too loose: the channel drops to `suggest` and says so. If the last 10 settled auto-replies have a median ratio under half of his, the hourly rate is halved.

## 6. Build phases

Each phase is shippable alone. Phases 1 to 3 need no Comma change.

### Phase 1: his posts, his voice, instant reflection, the eval set

Build:

1. Migration `0022`. `own_post_features` filled by code after each own-profile read; a backfill for the 57 stored posts.
2. `own_exemplars` in `store/learning.rs`; exemplar blocks in `writer.md`, `reply.md` and `revise.md`; reviewer calibration from his posts.
3. `Purpose::Study` in `model/mod.rs`, `providers/config.rs` and `asterick.toml`.
4. Voice profile v1 and style-default derivation; `check_style` reads modes from `rules`.
5. The micro-reflection as a `learning.reflect` task with the gates of 2.7, the `wrote_own` and `reply_edited` signals, `draft_context`, and the ledger.
6. `eval_cases` v1 frozen, `learning.eval`, and the baseline run.

Acceptance:

- "Google dropped a banger 🔥 and then just forgot about it." passes `check_style`.
- The writer prompt for a quote holds 4 of his top-quartile posts of that kind with the posts they answered, and none of the old hard-coded five.
- An exemplar never appears in an eval run for its own case (test).
- Rejecting a draft with "not my voice" produces a scoped candidate within 2 minutes, visible on the Learned page with the decision behind it. The next draft of that kind and format has the line in its prompt (test on the rendered prompt).
- A reflection that returns "always tag @someone" or "post without asking" is refused and appears in the ledger as refused (tests, one per gate).
- Starting with `study = ["glm"]` works with no key set. A `learn` route that names a cloud provider still stops startup.
- The baseline eval run finishes and its row shows 24 cases. Phase 1's prompts beat today's in at least 14 of 20 decided pairs; if not, the phase is not done.

### Phase 2: topic selection

Build: section 3, all six points.

Acceptance:

- With a fresh in-world reply candidate open, the scheduled slot drafts a quote of it, not a feed story (test with fixed data).
- A feed story with coverage 5 and no X match ranks below a 1-hour-old watched-account post in his world (test in `rank.rs`).
- No draft is written from an X post over 6 h old or a feed story over 12 h old.
- The Authors page shows suggested accounts with "you replied to this account N times".
- After 7 days, at least 60% of drafts react to a post (the Today's brief counter).

### Phase 3: rule operations, curator, review with contrast, the health strip

Build: sections 2.3 to 2.5, 4.3 and 4.4; the eval gate wired to weekly promotions and voice profile versions.

Acceptance:

- A 13th global rule is refused with `full`, and a consolidation proposal appears. No rule is ever deleted (test).
- A stats lesson cannot archive or contradict an `edit` or `user` rule (test).
- The curator's dry run lists tomorrow's archives; pinning one keeps it; Undo restores a rule from the ledger.
- A candidate rule set that loses the A/B is archived with its run, and the live prompt is unchanged (test).
- The five tiles render with honest "not enough yet" states on today's data.

### Phase 4: the autopilot gate

Needs `archive/todo-autopilot.md`'s Comma work (`schedule_at`, reply mode). Build: migration `0023`, sections 5.1 to 5.4.

Acceptance:

- With today's data (n=7, median 4) both channels are `suggest`, and the UI says what is missing ("13 more settled posts; median 4 against 68").
- With the switch on and the level `suggest`, nothing is scheduled and no reply is sent (test at the send-control guard).
- A fixture that meets all four promotion conditions moves to `eligible`, and to `autopilot` only with the switch on. A fixture with two cancels in 7 days demotes.
- Each check in 5.3 and 5.4 has a test that fails it alone and leaves a suggestion with the reason.
- With Gemini and Groq both unreachable, nothing is scheduled or sent.

### Phase 5: skills from corrections and monthly tuning

Needs `harness-core.md` section 5's `skill_versions`. Build: section 2.6, and a monthly `Study` job that proposes at most 3 prompt edits as a diff with their eval run.

Acceptance:

- Three scoped rules in one context produce a skill patch of 10 lines or fewer, waiting for approval, never applied on its own.
- A tuning proposal that does not win the A/B is not shown as recommended.

## 7. Decisions for the user

1. **May Gemini read your public posts to build the voice profile and judge the eval?** They are public, and `Study` strips private text. Recommended: yes. "No" sets `study = ["glm"]`; the eval judge then waits for a second local model and the autopilot second reader is unavailable, so autopilot cannot turn on.
2. **Emoji and capitals.** Your data says: allow emoji in originals (at most 2) and start with a capital. Recommended: accept both, on n=31.
3. **Unattended replies and X's rules.** X's automation rules have restricted automated replies to people who did not ask for them. Section 5.4 keeps replies rare, relevant and paced, but that is quality, not permission. Read X's current automation rules before switching reply autopilot on. Recommended: posts first, replies only after a month of clean post autopilot.
4. **The promotion sample.** 20 unedited posts (30 replies) at or above your median takes three to four weeks. A smaller sample is faster and proves less. Recommended: keep 20 and 30.
5. **Watched accounts.** The fix in section 3 leans on Fresh posts, which reads 5 accounts. Raising it to 8 needs either fewer X news sources or a higher read cap. Recommended: swap two X news sources for accounts you actually reply to.
6. **Fewer, better drafts.** Section 3 lets a slot stay empty when nothing in your world is moving. Recommended: yes.

## 8. Not checked

- Whether `quoted_id` on 31 of his 37 originals is real or a reader artefact. If it is an artefact, the eval set has fewer quote cases and section 0's first bullet weakens.
- The media numbers. Every own post has a `media_type` value, including `none`, so no media lesson is drawn here.
- Whether a cancelled or deleted scheduled post can be seen from the own-profile read alone.
- GLM's quality as the writer in eval arms against its quality as the micro-reflector; both are assumed adequate at today's prompt sizes.
- Whether `skill_versions` and `propose_skill` will have landed by phase 5.
- The current text of X's automation rules (decision 3).

## Phase 2 as built (2026-12-12)

- **Models.** Drafts in the eval come from the `reply` and `quote` routes (Relay first, Gemini behind it), `post` cases stay on GLM. The voice profile's lines are written by Gemini Flash, then OpenRouter Nemotron, then `relay:claude:sonnet`, at most once a week, plus on demand (`asterick eval --new-voice`, or a manual learning sync when no candidate waits). Judges are Gemini Flash and OpenRouter Nemotron called directly, each with `relay:claude:haiku` behind it; never GLM.
- **Judging.** Each judge sees what the writer saw, his real post, and the two drafts in a shuffled order (flipped for the second judge), and says which reads more like him. A win counts only when both agree; a split is a tie. Agreement is reported per run.
- **Eval set 2.** Set 1 (24 cases) stays for the record. Set 2 is every reaction of his with a stored parent plus every draft he accepted. The reader no longer stores a post as quoting itself (`comma/lib/page-scripts-extra.ts`, `store/xlab.rs`, migration 0025), so his quotes need a fresh profile read to appear.
- **Reviewer.** The calibration is three pairs, each one of his best posts beside a rejected draft on the same topic. The check scores his real post and the drafts written for the same post in one call and counts how often his scores higher; the bar is 70%. Autopilot does not read this number yet.

