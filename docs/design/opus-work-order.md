# Work order for Opus (from Fable, 2026-12-13)

Branch `feat/x-pipeline-review`. Paths are under `crates/core/src/` unless they start with another folder. Line numbers are at `8e5d7db`.

Rules for every task:
- Never start, stop or send anything to the live server on 8790 except GET. Never build the UI into `web/dist` while it runs.
- Every test server uses `dry_run = true`, a `VACUUM INTO` copy of the database, and the Comma stand-in (`data/test-night/stub_comma.py`), never the real Comma.
- One task, one commit. `cargo clippy --workspace --all-targets -j 2 -- -D warnings` and `cargo test --workspace -j 2` pass after each.
- Group D is the owner's to decide. Build what it says and change no default.

## A. Before switching over and turning on Draft

### A1. Runbook: the backup is taken from a running server
- **Why:** `docs/RUNBOOK.md`, "Switching to the new build": step 1 copies `asterick.sqlite` and step 2 stops the server. A file copy of a running WAL database is not a backup.
- **Change:** swap steps 1 and 2. Offer the safe alternative that works while it runs: `python -c "import sqlite3;c=sqlite3.connect('data/asterick.sqlite');c.execute(\"VACUUM INTO 'data/backups/asterick-pre-switch.sqlite'\")"`.
- **Also, in "Rolling back":** the e2e showed the old exe with the old toml opens a version 38 database with the data intact. Say that restoring the backup is only needed if the database itself is damaged; otherwise he loses the day.
- **Also, add step 9:** "Watch your first Send. Comma's press has never run with this binary. If the composer stays open, the channel pauses itself; check your profile before resuming."
- **Done:** the section reads stop, back up, build UI, start, check the pill, first Send.

### A2. Dry-run click test of the new UI at HEAD
- **Why:** the component revamp changed 183 UI files after the last e2e and was checked only by loading pages. Send is the one control Draft depends on.
- **Before:** `git diff --quiet b566f34..HEAD -- crates asterick.toml` (true today, so `target-night/release/asterick.exe` is current; rebuild if not). Build the UI to its own folder: `cd ui && npm install && npx vite build --outDir ../data/test-night/web-head`.
- **Config** `data/test-night/clicks.toml`, copied from `e2e.toml`: bind `127.0.0.1:8791`, database `data/test-night/clicks.sqlite` (fresh `VACUUM INTO`), `web_dir = "data/test-night/web-head"`, `[autopilot] dry_run = true`, `[comma] endpoint` = the stand-in on 8795 with its `DB` pointed at `clicks.sqlite`, `[reply_first]` window `00:00` to `23:59`.
- **Fixtures**, inserted into the copy before start (confirm columns with `.schema`). Three posts created 5 minutes ago with 5,000 views: `F1` by `alexocheema`, `F2` by `Kalshi`, `F3` by `sahill_og`. For each:
  - a `reply_candidates` row, `state = 'open'`, `expires_at` two hours ahead;
  - two `reply_suggestions` rows (`kind` `question` and `take`);
  - for F1 and F2 an `autopilot_log` row: `channel 'replies'`, `status 'skipped'`, `parent_id`, `parent_handle`, the text, `checks = [{"name":"approval","passed":true,"detail":"waits for your Send: the channel is on Draft"}]`, `detail = 'waiting for your approval (the channel is on Draft)'`. F3 has no log row, so it shows under "Other fresh posts".
- **Script** `data/test-night/clicks.mjs`, puppeteer-core from `C:\Users\vishu\AppData\Local\Temp\xpr-work\node_modules`, Chrome from `[ship_log] chrome`. Find controls by role and accessible name; a control with no name is a finding (add an `aria-label`). Record every request, console error and page error.

| # | Do | Expect |
|---|---|---|
| 1 | Open `/x` | Pill says Replies Off, Posts Off, Dry run |
| 2 | Replies: click Draft | `PUT /api/autopilot/replies/mode {"mode":"draft"}` 204. Pill says Draft. "Ready to send" lists F1 and F2 |
| 3 | Click Auto | An `alertdialog` opens and no request is sent. "Keep Draft": still no request. Auto again, "Turn on Auto": `PUT .../mode {"mode":"auto"}` 204. Then back to Draft |
| 4 | F1: Send | `POST /api/replies/candidates/F1/send` answers an error whose text starts "Dry run: nothing was sent". The UI shows that text and does not crash. The copy has a new `autopilot_log` row for F1, `skipped`, with a `dry_run` check. The stand-in's log has no `x_compose` |
| 5 | F2: Edit, change two words, Send | The new `dry_run` row carries the edited text |
| 6 | F3: open the row, Dismiss, pick a reason | `POST .../F3/dismiss` 2xx. `reply_candidates.state = 'dismissed'` with the reason. The row is gone |
| 7 | `/x/setup#automation`: "Replies a day" to 50, Save | The bound shows; either Save is blocked or the 422 text shows ("replies per_day must be from 1 to 8, not 50"). `fetch` of the same body from the page returns 422. Then 4, Save: 200; after reload the field says 4 and Today says "of 4". Reset to 8 |
| 8 | `/x/setup#accounts`: Auto on for @Kalshi, then off | `PUT /api/authors/Kalshi/auto` 204 twice; the switch reads back |
| 9 | Stop everything | `POST /api/autopilot/stop` 204. Pill says Off, Off, Reading off |
| 10 | `/x/posts`, Log, "Dry run" | The rows from steps 4 and 5 |
| 11 | Whole run | No console or page error. No failed request except steps 4, 5 and 7 |
| 12 | After | Live database: max `autopilot_log.id` unchanged. 8791 stopped by PID |

- **On a failure:** fix it in `ui/`, rerun the whole table. Write the result to `docs/design/overnight-tests-clicks.md`.
- **Done:** all 12 rows pass on one run at the final commit.

Nothing else blocks Draft. Group B does not block Draft for replies; until B lands, Draft for posts is safe but produces nothing.

## B. Build in public quality

Source: `docs/design/bip-test-results.md` (54 versions, 0 drafts). Its Gate section is still a placeholder; read it when filled. Take the rejected versions from the lab database under `data/test-night/bip-lab/` as test inputs. Do B6 before B1.

### B1. Hype words pass the autopilot gate
- **Why:** a planted "just shipped something insane ... massive upgrade" passed every check and would have been scheduled.
- **Where:** `autopilot/posts.rs:211-214` (`cheap_checks`, `house_rules`). The hype list is `TELLS` in `engine/project.rs:563`, used by `humanized` (`:631`).
- **Change:**
  ```rust
  let house_rules = checks::check_fixed(&candidate.text).err().map(|r| r.to_string())
      .or_else(|| crate::engine::project::humanized(&candidate.text).err())
      .or_else(|| privacy::violation(&candidate.text, never));
  ```
  Not in `press_for_you`: what he types and sends himself is his call.
- **Test** in `posts.rs`: `a_hype_post_never_clears_the_gate`. The planted text, in Draft and in Auto: the tick is `Skipped` with `house_rules` failed and the fake hands were never called.
- **Done:** the test passes and the planted post in the lab is refused.

### B2. False code-check rejections (16 of 20)
- **Where and change:**
  - `engine/checks.rs:102-116, 348`: "my site", "my website", "my portfolio" are refused as self-promotion even as the gloss of a project. Allow the phrase when it sits next to a known project name (`Portfolio, my personal site`; `my site, Portfolio`). Pass the project names in; keep the ban everywhere else.
  - `engine/checks.rs:164, 281`: "most" matches inside "at most". Next to the existing `local-first` replace, also neutralise `at most` and `at first`.
  - `engine/checks.rs:274-276, 436`: "no concrete detail" on texts with "2 slots" and "2-3 options". Write the failing tests first from the rejected lab versions, then fix `numbers` or `shares_detail` so a number that is in the source counts.
- **Tests** in `checks.rs`: one per case, named for the text (`my_site_as_the_gloss_of_portfolio_is_not_promotion`, `at_most_is_not_a_superlative`, `two_slots_is_a_concrete_detail`), plus one each that the real offence still fails ("check out my site", "the most advanced").
- **Done:** rerunning the code checks over the 54 lab versions leaves no rejection that the tester marked false in these three classes.

### B3. The gloss check forces one template
- **Why:** 15 of 20 rejections; 43 of 54 versions open with `Name (my ...)`. It rejected the run's best version.
- **Where:** `engine/project.rs:31` (`GLOSS_WORDS = 3..=8`), `:181-217`.
- **Change:** accept a description of 3 to 15 words directly before or after the first mention, in the same sentence: `Name (…)`, `Name, …`, `Name , …` (his spacing), `Name is …`, `… called Name`, `my … Name`, `my …, Name`. Whether the description is any good is the editor's job, not this check's.
- **Tests:** accept "a local AI app called Asterick", "my local AI app Asterick", "Asterick , my local AI app", "my personal site, Portfolio", "Relay is a program on my computer that connects my projects to AI like Claude and Gemini". Reject "Asterick now starts in 81 s" and "Asterick is great".
- **Done:** lab versions V45 and V37 pass the check.

### B4. The facts feed
- **Where and change:**
  - `shiplog/pick.rs:220`: `real.iter().take(MAX_CHANGES)` lists the newest. Sort by `added + removed`, largest first, then take.
  - `shiplog/pick.rs:199-205`: the headline is the first subject with a digit. Use the largest change; a digit only breaks ties.
  - `shiplog/pick.rs:53`: in `CHORE`, `docs?:` is followed by `\b` and never matches "docs: x". Move the prefixed forms out of the `\b` group: `^(?:(?:merge|wip|…|minor)\b|docs?:|chore:)`.
  - `shiplog/collect.rs:25, 397`: lines are cut at 180 characters, once inside a number ("about 35" for 350 ms). Cut at the last word boundary under the limit, and never right after a digit: back off to before that number.
  - `shiplog/collect.rs:161`: subject and body are joined by one newline, so the subject is glued to the first sentence. Join with a blank line.
  - `shiplog/collect.rs:301-303`: the number pattern reads "UTF-8 call bodies" as "8 calls" and has no "tok/s". Require that the number is not preceded by a letter or a hyphen; add `tok/s`, `t/s`, `tokens per second`, and `K` before a unit ("~14K tokens").
  - `shiplog/collect.rs:316-325`: a sentence must start with a capital or a digit, so list items and "llama.cpp …" are dropped. Strip a leading "- " and allow a lowercase start for a list item.
  - Design-note numbers: commit-message numbers go first; take at most 2 of `MAX_NUMBERS` from docs, and none from files named `*plan*`, `*review*`, `*report*` or `*test*`.
- **Tests:** in `pick.rs`, `the_biggest_changes_are_listed_not_the_newest` and `a_docs_commit_is_a_chore`. In `collect.rs`, `a_line_is_never_cut_inside_a_number`; `tok_per_second_is_collected` with "427 to 656 tok/s", "loads in 81 s (was ~3 min)", "~14K tokens, ~15 s" (commits `fb3badf`, `872200e`); `utf_8_is_not_eight_calls`.
- **Done:** the facts for 13 Dec name the three-tab X Manager, the safety layer or the lines cut, and no "Measured" line comes from a plan or a report.

### B5. The voice reference quotes an engine draft
- **What I checked:** the stored voice data is clean. `copy_x_lines` (`store/corpus.rs:251`) and `own_samples` (`store/outcomes.rs:290`) take `writer = 'him'` only, pasted drafts are relabelled (`outcomes.rs:596-603`), and none of his 29 originals matches a draft. The pollution is in the prompt.
- **Where:** `crates/core/prompts/project_writer.md:25-27`. The first "real post" is engine draft 65 (rejected; its post is labelled `asterick`).
- **Change:** delete the two hard-coded quotes and fill that block from his highest-standing `him` originals at run time. Check that `own_exemplars` (`store/outcomes.rs:332-349`) filters `writer = 'him'`; it filters kind and standing only as written. Add the filter if `choose` does not.
- **Test:** `the_writers_examples_are_only_posts_he_wrote`: an `asterick` original with the best standing is never an example, and the built prompt does not contain "running GLM-4.7-Flash locally".
- **Done:** no line in any prompt file is presented as his that he did not write.

### B6. "crazy" is banned
- **Why:** it is his most used word, 8 of his 33 real posts fail `humanized`, and he said his catchphrases are fine.
- **Where:** `engine/project.rs:581`. Remove it from `TELLS`.
- **Test:** add "The crazy thing is while working on this project I created another project called Comma" to the lines the test at `project.rs:839` accepts.

### B7. Small, same group
- `engine/project.rs:302`: a plan with no skip reason and fewer than two angles becomes a permanent skip. Return a failure that the next run retries.
- `store/learning.rs:213-222`: lessons learned from his news posts ("about 20 words or fewer", "don't tack on a question") reach project posts. For made stories, leave out lessons with `origin IN ('own_posts','stats')`; keep `origin = 'user'` and the retry and correction lines.
- `store/retries.rs:424`: reasons are grouped by exact text. Drop a reason whose words are 80% those of a newer one, and any under 4 words of content ("not sure but didnt like").

## C. Reply quality retest

- **When:** after B is merged, on the same build.
- **Run:** the method of `overnight-tests-writing.md`: `POST /api/replies/candidates/{id}/suggest` for the same 10 stored candidates, plus one each for xenovacom and Prince_Canuma (insert a stored post of theirs if the copy has none), and the same 2 pasted links. Same stand-in, same scorer model (Sonnet), same four marks out of 5.
- **Budget:** 50 model calls, hard stop.
- **Baseline:** mean 3.04, "worth posting" 2.42, over 30 options.
- **"Clearly higher" means all of:**
  - mean at least 3.6 and "worth posting" at least 3.2;
  - at least half the posts have an option with "worth posting" 4 or 5;
  - no option shown that its judge failed; no option repeating a corpus line; at most one catchphrase per set; no JSON failure.
- **Result:** `docs/design/overnight-tests-writing-2.md`, with every text and its marks. A pass makes replies fit for Draft with less editing. It does not open Auto: that still needs days of his own sends.

## D. Owner decisions. Build the switch, do not flip it

### D1. The 8.5 bar as one config value
- **Change:** replace `PROJECT_MIN_SCORE` (`engine/pipeline.rs:36`; used at `:412`, `:417` and `engine/pipeline/project.rs:9, 351, 411, 749`) with `[ship_log] min_score`, default `8.5`, range 5 to 10. `[autopilot.posts] auto_min_score` stays a separate key and start-up refuses a value below `min_score`. Show it read-only in Setup, Automation.
- **Test:** `the_project_bar_comes_from_the_file`: at 6.5 a version marked 6.8 is stored; at 8.5 it is not.
- **Evidence for him:**

| Bar | What the data says |
|---|---|
| 8.5 (now) | 0 of 34 marked versions cleared it; mean 5.38, best 6.8. 9 stories, 42 calls, 0 drafts. Of 92 older drafts, 3 reached 8.5, all memes he rejected; his 9 posted drafts top out at 8.4 |
| 7.0 | The reviewer's own prompt says 7 means "you would post it yourself". Passes nothing in this sample |
| 6.5 | Passes V48 and V57, both postable by the scorer, and V54, which invents a motive. So the editor and the claim check behind the bar must hold. About 3 drafts from 9 stories |

### D2. Kobra code (personal-use licence), only if the repo is or becomes public
- **Check:** `gh repo view --json visibility`.
- **Files and replacements:**

| Kobra file | Used by | Replace with |
|---|---|---|
| `ui/src/kit/kobra/Conversation.tsx` (92 lines) | `ui/src/chat/ChatPage.tsx:7`, `ui/src/chat/TurnView.tsx:3` | `ui/src/kit/arc/ChatThread.tsx` (MIT) for the column, and our own bubble: a `div` with our radii and the arrival on the motion tokens |
| `ui/src/kit/kobra/ThemeIcon.tsx` (75 lines) | `ui/src/shell/Sidebar.tsx:11` | Our own: lucide `Sun` and `Moon` cross-faded on the motion tokens |

- Comments that credit Kobra for a value or an idea (`ui/src/styles.css:20, 49`, `ui/src/shell/shell.css:83`, `ui/src/kit/tailwind.css:3`) may stay.
- **Done:** `ui/src/kit/kobra/` is gone, `grep -ri kobra ui/src` finds comments only, tsc and build pass, the chat and the sidebar look the same in a screenshot.

### D3. Not to be decided here
His voice or the house voice for project posts: capitals as a rule (`engine/project.rs:410`), "follow me", lowercase. B6 is the only voice change in this order.
