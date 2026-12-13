# Pipeline quality fixes for Opus (from Fable, 2026-12-13)

Build on `xpr/work-order` (in `C:\coding\asterick-xpr-wo`) after its A and B commits. Do not redo B1 to B7. Paths are under `crates/core/` unless they start elsewhere; line numbers are that branch's. The work-order's rules still hold: never touch 8790, dry run on a copy, one task one commit, clippy and tests green.

## What the tests say

- **Build in public:** 54 versions, 0 drafts. Context 6.7, truth 8.2, hook 4.4, voice 4.1. Nine models scored 4.1 to 5.2 on the same prompts, and 6 of 7 wrote the same "contents page" post. The model is not the problem. The plan writes the post's sentence, the writer's rules fix its order (name and gloss, explanation, number), and no shape allows an opinion or a pose.
- **Replies:** Sonnet 6.0, Opus 6.15, Neon 5.92, Nemotron 5.48, gpt-oss 3.35. gpt-oss sits above Nemotron on the route. Two models wrote "Wadu heck is that giant green tiled stove" word for word, because the same lines of his are shown as phrases in every prompt.

## The owner's voice rules (use this text wherever a prompt needs it)

Save as `prompts/larp_rule.md` and include it in the writer, reviewer, editor, claim-check and second-reader prompts:

```
His voice includes play: bravado, irony, banter, a character he puts on for one post. A pose is not a claim.
Facts about the work (a number, a feature, a result, a user) must be in the source, exact. "CEO of a company
with one employee" is a pose. "cut the load time to 81 s" is a claim. Empty hype stays out: a big word with
no fact beside it. Every post tells a stranger what the project is.
```

Order of work: P1, P2, P3 together (one prompt family), then P4, P5, P6, then P7.

---

## P1. The planner picks one fact and one tension, and writes no line of the post

- **Why:** `PLAN: what changed` carries the metaphor and the gloss, so every version is the same post.
- **Files:** `prompts/project_plan.md` (the list from `"changed"` to the end of `"angles"`, and the JSON line); `src/engine/project.rs:343-392` (`PlanReply`, `planned`), `:498-517` (`plan_block`); `ui/src/x/bip/StoryCard.tsx:396-425` (labels).
- **Prompt, replacing that list:**

```
You do not write the post or any line of it. You choose what it is about.

- "fact": the ONE fact a stranger would not expect, copied from the FACTS, exact. Look first at lines
  marked Before/after, Problem and Day: a number that moved, something that broke, something that took
  absurdly long. A list of what shipped is never the fact. With no number in the FACTS, take the one
  visible, checkable detail.
- "tension": why that fact is worth a post, in one sentence: what he expected against what happened,
  what it cost him, what is funny, annoying or a little absurd about it, or what someone who has done
  this would argue with. If there is none, reply {"skip": "<why, one line>"}.
- "context": the fewest plain words a stranger needs: what the project is (3 to 15 words) and any term
  the fact needs explained. Nothing else.
- "shape": the ONE shape that fits this fact and tension best.
  - story: it went wrong or annoyed him, what he did, where it stands.
  - number: the fact is the hook, said first, then what it measures and his honest reaction.
  - hot take: an opinion the fact earned, said flat, that a practitioner could disagree with.
  - question: his data point, then one question only people who have done this can answer in a line.
  - larp: he plays it up: bravado, mock seriousness, a character, banter. The fact under it stays exact.
  A shape that appears twice in RECENT SHAPES is not available. Do not default to number.
- "other_shape": a different shape that could also carry it, or "".
- "leave_out": what else in the FACTS is true and stays out of this post. One post, one fact.
- "about": one plain sentence for the owner on what the post will be about. The writer never sees it.
- "needs_picture", "picture", "picture_why": as before, decided once for the post.

You never write a first line, a metaphor, a comparison or a joke. If your "tension" would read well as a
line of the post, rewrite it as a plain description. "the prompt is small" is a description. "it works
like a contents page" is a line: not allowed.
```
  JSON: `{"fact","tension","context","shape","other_shape","leave_out","about","picture","needs_picture","picture_why"}`.
- **MODE section, same file:** drop the fixed orders.
  - `intro: account`: "who he is, and the one project that proves it. The others get at most one clause together. Never a list of names with labels."
  - `first_post`: "a stranger must come away knowing what it is and why he built it. No fixed order."
- **Code:**
  - No migration. Store `about` in `story_plans.changed`, `tension` in `why_care`, `fact` in `number`, `context` in `intro`.
  - `planned()` builds the angles itself: version 0 has `format = shape`; version 1 `other_shape`, or "your choice" when empty; version 2 "the boldest: larp if neither is, otherwise the plainest". `ThinPlan` when `fact` or `tension` is empty.
  - Add `RECENT SHAPES` to the message: the `format` of the chosen version of his last 4 posted stories.
  - `plan_block` becomes `BRIEF` (the fact, the tension, context, leave out) then `VERSIONS` (one shape each). `about` is not in it.
  - UI labels: "About", "The tension", "The one fact", "Context", "Picture".
- **Tests** (`project.rs`): `the_plan_carries_one_fact_and_one_tension_and_no_angle_text`; `a_shape_used_twice_lately_is_not_offered` (the prompt lists it under RECENT SHAPES); `a_plan_without_a_tension_is_thin`.
- **Done:** on the three bake-off packets (lab log lines 66, 36, 10) no plan field contains a metaphor, and the three plans pick at least two different shapes.

## P2. The writer shapes the post; it does not fill an outline

- **Files:** `prompts/project_writer.md` (opening paragraph, "Every version", line 24, the "Never" list, the `format` list in the JSON line); `src/engine/project.rs:704` (`humanized`).
- **Prompt text.** Opening paragraph and "Every version" become:

```
You get his work as FACTS and a BRIEF thought through before writing: the one fact, the tension, the
context a stranger needs, what to leave out. The BRIEF says what the post is about. How it says it is
yours. Write one post per VERSIONS line: the same idea in genuinely different shapes, with a different
first line and a different way in.

## Every version
- Opens on the fact or the tension, never on a description of the project. The first line makes sense
  alone to a stranger and makes them want the second.
- Gives the context: somewhere in the post, in his words, the reader learns what the project is (3 to 15
  words beside its name). Not always "Name (my ...)", not always first.
- Uses the one fact, exact, once, with what it measures. Nothing from "leave out".
- Is not a changelog. If it reads "X now does Y / it does Z / the number", start again from the tension.
- Under 280 characters, one to four short lines.

## The shapes
(the five lines from the plan prompt, then:)
larp: he may pose. Bragging about something small on purpose, mock outrage at his own bug, talking to the
reader like chat, a title he gives himself. The pose is obviously a pose and every fact inside it is exact.
```
  - Line 24 ("never a victory lap") becomes: "unsure or funny when it is true. a victory lap is fine when the lap is the joke and the number is real."
  - "Never", first item: "launch talk: excited, thrilled, proud, happy to share, just shipped, just dropped, game changer, revolutionary. A big word (huge, insane) only once, right beside the number that earns it."
  - "Never", last item: "praise of his own work with nothing under it. facts, numbers or claims about the work that are not in the FACTS."
  - Add `{{LARP_RULE}}` above "Never". `format` in the JSON: `story|number|hot take|question|larp`.
- **Code:** `humanized` allows one `PLAYFUL` word beside a digit, as `humanized_at_gate` already does (`project.rs:710-757`); make the two one function. `introduced` (`:285`) stays as B3 left it.
- **Tests:** `a_big_word_beside_its_number_passes_and_alone_it_fails`; in `pipeline/project.rs`, `the_writer_is_given_a_brief_not_an_outline` (the user message has `BRIEF` and no "what changed").
- **Done:** covered by P7.

## P3. Teach how he makes a point, not what he says

- **Why:** his lines are shown as "the sound" (posts) and as "Words he reuses / Formats" (replies, `src/engine/his_voice.rs:139-195`), so models stamp them.
- **Storage:** migration `0039_voice_moves.sql`, additive: `ALTER TABLE voice_corpus ADD COLUMN move TEXT; ALTER TABLE voice_corpus ADD COLUMN move_label TEXT;`.
- **Annotate once**, on Sync now (`src/engine/learn.rs`), for X lines with `move IS NULL`: 20 lines a call on the `shiplog` route (about 4 calls for his 77 lines). Prompt:

```
Below are real lines Vitthal posted on X, numbered. For each, say in one sentence the MOVE it makes: what
he noticed, the stance he took, where the humour or force comes from, how it is built (how long, where it
stops). Describe it so someone could make the same move about a different subject. Do not quote the line
or praise it. Then one label: observation, complaint, bravado, self-deprecation, deadpan, question,
banter, exaggeration, report.
Reply with JSON only: {"moves":[{"n":1,"label":"...","move":"..."}]}
```
- **Pick** (new `Guidance::with_moves`, `src/engine/guidance.rs`): from `voice_corpus` lines with a move, X tone only.
  - Eligible: 6 words or more for posts (originals), 4 or more for replies (his replies); no link; not label `report`. This keeps "Wadu heck" out of every prompt.
  - Six for a post, eight for a reply: 2 with the best standing, 2 nearest the brief's fact and tension (`corpus::closest`), the rest to cover labels not yet shown. At most 2 per label, and at least one of bravado, exaggeration or banter.
  - Rotate: order the candidates with a seed from the story or post id, so two prompts rarely show the same set.
- **Present** as `{{HIS_MOVES}}`, replacing `{{HIS_POSTS}}` (`project.rs:483`) and, in `reply.md`, the card's phrase and format lines:

```
HOW HE MAKES A POINT (real lines of his, each with the move it makes)
- [bravado] "<line>"
  move: <the sentence>
Learn the moves: what he notices, where the joke sits, how early he stops. Never reuse his words, his
openers or his catchphrases.
```
- **Replies:** in `his_voice::card` delete "Words he reuses" and "Formats"; keep Length and Habits. In `prompts/reply.md` replace the sentence that lists `"X ahh moment", "uncles who ..."` with: "His slang is his: use a word of it only where the reply would stand without it."
- **Check:** a post version sharing 6 words in a row with a shown line is rejected (replies already reject 8).
- **Capitals:** `case_line` (`project.rs:461`) follows his numbers: when 60% or more of his originals start with a capital (25 of 33 today), say so. One line to revert if he prefers the lowercase house style.
- **Tests:** `moves_are_shown_with_the_move_not_as_phrases`; `a_blurt_is_never_a_style_reference`; `two_stories_do_not_get_the_same_six_lines`; `a_version_that_lifts_six_words_of_his_is_rejected`.
- **Done:** every X line has a move; no prompt contains "Words he reuses" or "Formats:".

## P4. Facts: give the planner something surprising (what B4 and B5 left)

- **Files:** `src/shiplog/collect.rs`, `src/shiplog/pick.rs:87, 135, 218-225`, `src/shiplog/make.rs:298`.
- **Change:**
  - New fact lines, built in `collect.rs` from commit subjects and bodies:
    - `Before/after:` a sentence with two numbers of the same unit joined by "to", "from … to", "was" or an arrow.
    - `Problem:` the first body sentence with was, used to, broke, failed, slow, stuck, instead of, because.
    - `Day:` the commit count with the first and last commit time, and "the same thing fixed N times" when 3 or more subjects share their first three content words.
  - Order in `pick.rs:218-225`: Before/after, Problem, Measured, Day, then at most 3 Shipped.
  - `pick.rs:87, 135`: a day with no number is still a story when it has 3 or more real changes and a picture candidate (Portfolio, 11 Dec: 14 changes and a visitor globe).
  - `make.rs:298`: take the screenshot after the plan, and only when it says `needs_picture`.
- **Tests:** `a_before_and_after_is_one_fact` ("427 to 656 tok/s"); `the_problem_comes_from_the_commit_body`; `a_day_of_real_changes_with_a_picture_is_a_story`; `no_screenshot_unless_the_plan_asks`.
- **Owner's own switch, not code:** Vider is paused but still "may post" in Setup, Projects, so intros list it.

## P5. The judges follow the same rules; the bar stays 8.5

- **Files:** `prompts/reviewer.md`, `prompts/editor_rules.md`, `prompts/verify.md`, `prompts/autopilot_post.md`.
- **Change:**
  - Include `{{LARP_RULE}}` in all four. In `reviewer.md` grounding becomes "0 if a fact about the work is invented or exaggerated. A pose or a joke is not a fact."
  - `reviewer.md`, for his own work, in place of the news paragraph: "A post about his own work that only lists what changed is a changelog: hook 5 or less, shareability 4 or less, replyability 4 or less, however accurate."
  - `reviewer.md` voice: "sounds like him: it makes one of the moves under HOW HE MAKES A POINT. Tidy lowercase with no move: 5 or less. A stamped catchphrase: 3 or less." Give the reviewer `{{HIS_MOVES}}`. Drop "28 followers".
  - `editor_rules.md`: delete "Prefer the version where the number comes first". "The first line names the thing and the result" becomes "The first line makes sense alone; the post says what the project is somewhere." "No adjectives about his own work" becomes "No praise with nothing under it." Replace the "Formats that work" line with the five shapes.
  - Leave the weights (`src/engine/review.rs:62-67`) alone, so marks stay comparable with the 34 on record.
- **The bar:** stays 8.5 (D1 makes it `[ship_log] min_score`). What to expect, so nobody reads the retest wrongly: the reviewer's mean was 5.38 and its best 6.8, with shareability 2 to 5. These changes should lift hook, voice and shareability or replyability by about 2 points each, which moves the mean to about 6.5 to 7 and the best of a story to 7 to 8. Clearing 8.5 takes roughly hook 9, reply 8, context 9, voice 8, specificity 9. So 8.5 will still pass little. That is evidence for the owner, not a reason for Opus to move it.
- **Tests:** prompt-shape tests only: each of the four prompts contains the larp rule; `editor_rules.md` no longer contains "number comes first".

## P6. Reply routing

- **File:** `asterick.toml:112-113, 122`; the same defaults in `src/providers/config.rs:300-330`.

```toml
reply = ["relay:claude:sonnet", "relay:gemini-web:Neon", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", "gemini:gemini-3.5-flash", "gemini:gemini-3.1-flash-lite", "gemini:gemini-3.5-flash-lite", "groq:openai/gpt-oss-120b", "glm"]
quote = (the same list)
check = ["gemini:gemini-3.5-flash", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", "relay:claude:sonnet", "groq:openai/gpt-oss-120b", "relay:claude:haiku", "glm"]
```
- **Why this `check` order:** the judge is never the writer's model (`router.rs:822-831`). With Sonnet writing, the judge is Flash or Nemotron; with Neon or Nemotron writing, it can be Sonnet. `check` also runs the worth step on every candidate, so Sonnet must not lead it.
- **Code:**
  - `relay:<target>` already passes the target through (`config.rs:70-81`), and Relay accepts `gemini-web:Neon` (`relay/src/config.rs:78-86`). Add a parse test and confirm how Relay takes the thinking level; use what the bake-off used (high) and say which in the commit.
  - Relay's Claude cap is 60 a day and a story needs 5. Add `[providers.relay] reply_claude_per_day = 25`: for `reply`, `quote` and `check`, a `relay:claude:*` step is skipped once today's `provider_calls` for those tasks on Relay Claude reach it. Sketch, in `chat_on_route` beside the `avoid` test: `if hop.is_relay_claude() && purpose.is_reply_side() && self.relay_claude_today(purpose).await? >= budget { continue; }`.
  - A Relay answer of busy or capped (Gemini web: 20 an hour, 40 a day) must move to the next step, not fail the reply.
- **Tests:** `relay_gemini_web_is_a_route_step`; `replies_leave_claude_calls_for_project_posts`; `a_capped_relay_step_moves_on`; in `src/engine/substance.rs`, `a_catchphrase_or_awe_alone_says_nothing` with "Wadu heck", "HAGWERK vibes", "316 tok/s on Metal 4 wild".
- **Done:** on a dry-run copy, ten `suggest` calls show `served_by` Sonnet first, then Neon when the budget is set to 0, then Nemotron when Relay is stopped.
- **Not now:** the bake-off's Hydrogen for project posts. Keep `shiplog` on Sonnet through P7, so the retest measures the plan and prompt, not a model swap.

## P7. The retest

- **Same fact packets.** Replay the lab's stored facts for R1, R4, R5, R6 and R7 (stories 2939 to 2943 in `data/test-night/bip-lab/`) through the new plan and writer: run A, 5 stories. Then run B: R1 and R5 again with the new facts feed (P4), to show what the facts add.
- **Budget:** 7 stories at 5 Relay calls is 35, plus 4 for the P3 annotation: 39 of the day's 60. Hard stop at 45. Scoring is the Opus tester's own, blind, with the old rubric (context, hook, truth, voice, human, worth). Mix in six old versions as anchors: V45, V48, V57 and three average ones; if their marks move by more than 1, say so. One Gemini web Neon call reads the set for tone only.
- **Pass, against the 54-version baseline:**

| Measure | Baseline | Pass |
|---|---|---|
| Hook, voice, worth (means) | 4.4, 4.1, 4.5 | each 6.0 or more |
| Context | 6.7 | not lower |
| Truth | 8.2 | 8.0 or more, and no invented fact about the work. Poses are listed, not counted |
| Versions opening on name and gloss | 43 of 54 | a third or fewer |
| Shapes | one | 4 or more different shapes picked over the 5 stories; no metaphor shared by a story's versions unless it is in the FACTS |
| Postable by the scorer (worth 7, truth 8, context 7) | 3 versions in 9 stories | a version in 3 of 5 stories |
| Reviewer, best of each story | about 6.3 | mean 7.0 or more, and correlation with the scorer's worth still 0.7 or more |
| False code-check rejections | 16 of 20 | 1 in 10 or fewer |
| Calls a story | 5 | 5 or fewer |

- **Report** how many versions clear 8.5, 7.5 and 7.0, beside which of them the scorer called postable. That table is what the owner needs for the bar.
- **Replies:** run section C of `opus-work-order.md` on the new route. Its pass bar stands. Add: no reply that is a catchphrase or awe alone reaches the options.
- **If it fails:** hook and voice up but worth flat means the facts are still thin (P4). Shapes varied but voice flat means the moves are not landing (P3): read ten prompts and check what was shown. Do not add a judge or a check in response.
- **Result:** `docs/design/pipeline-retest.md`, with every text, its marks and the plan that produced it.

---

## P7, ready to run (Opus, 2026-12-13)

P1 to P6 are in `xpr/pipeline-fixes`. The retest is not run: it needs 39 Relay calls after the daily reset. Everything it needs is ready:

- **Release:** `C:\coding\asterick\target-wo\release\asterick.exe`, built from this branch. Its `shiplog` CLI now takes `--story <id>` (draft a story already in the copy, from its stored facts), `--date YYYY-MM-DD` (make that day's ship log from the repos with the new facts feed) and `--moves` (write the P3 moves first, as Sync now does). It only ever opens the `--db` copy.
- **Script and fixtures:** `docs/design/retest/p7.py` and `docs/design/retest/fixtures.json`. Run A clones the lab stories 2939 (R1), 2940 (R4), 2942 (R5), 2941 (R6) and 2943 (R7) with their own facts into a copy of `data/test-night/bip-lab/lab.sqlite`, writes the moves once, and drafts each. Run B copies that, leaves only Asterick postable, and makes 2026-12-13 (R1) and 2026-12-11 (R5) from the repo. The config is `lab.toml` with the new `reply`, `quote`, `check` and `shiplog` routes, never port 8790.
- **Budget guard:** it reads Relay's `/usage` before every story, will not start with fewer than 39 Claude calls left, and stops once the retest has spent 45.
- **Output,** in `C:\coding\asterick\data\test-night\retest\`: `runA-*.txt` and `runB-*.txt` (the CLI's own report per story), `results.txt` (every version with its plan, marks and reasons) and `sheet.md` with `sheet-key.json`: every new version and the six anchors (V45, V48, V57 and the average V18, V22, V50), shuffled and lettered, for the blind scoring with the old rubric. `--prepare` makes the copies, the config and an anchors-only sheet with no model call.
- **The one command,** after the reset, from `C:\coding\asterick-xpr-pipe` with Relay running:

```
python docs/design/retest/p7.py
```

- **Not in the script:** the blind scoring (the Opus tester's own), the one Gemini web Neon read for tone, and the replies part (section C of `opus-work-order.md`, which needs a server on a copy; replies now spend up to `reply_claude_per_day` = 25 Relay Claude calls, so run it after the stories, or set it to 0 for the run). P6's "ten `suggest` calls" check belongs to that part too. Write the result to `docs/design/pipeline-retest.md` as P7 says.
- **What P6 confirmed without a live call:** Relay routes `gemini-web:Neon` to that picker entry (`relay/src/config.rs`, `route()` and its test), and takes the thinking level as the body's `thinking` (or `reasoning_effort`), defaulting to its own medium. Asterick now sends `"thinking": "high"` with every `relay:gemini-web:*` step, as the bake-off ran it.
