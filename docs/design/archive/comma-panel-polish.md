# Comma side panel: polish pass and the Run button

Follows `docs/design/comma-panel.md`. Written from the twelve shots in `comma/preview/shots/` (400 px, 2x) and the source in `comma/entrypoints/sidepanel/`. Where this file and the first spec disagree, this file wins.

Scope: `sidepanel/*`, `sidepanel/style.css`, two small modules in `comma/lib/`, and the preview harness. No engine change.

All coordinates below are CSS px at 400 px width. Every check is made by running `pnpm run shoot` in `comma/` and looking at the named shot.

## What the QA notes got right and wrong

| QA note | Verdict |
|---|---|
| Step lines and totals clip with no ellipsis | True, and worse than noted: the whole expanded body is about 440 px wide inside a 344 px box. The preview's right edge and every step duration are cut off too. One cause (item 1). |
| Caption touches the preview | True. It overlaps by 4 px (item 2). |
| "Reading article" twice | True (item 3). |
| Job-run title truncates "despite room" | False. Icon + name + chip + status + chevron need about 372 px and have 344. The fix is to take width out of the line, not to change the flex rules (item 6). |
| Faint "Waiting" ring in light | True (item 13). |
| Dead space under Recent | Not a defect. The footer is pinned to the bottom on short content; leave it. |
| Four cards push everything below the fold | True. Active starts below 900 px (item 7). |
| Amber too strong in dark; submit card looks like a site request | True (items 8, 9). |
| Disabled Send looks like a dim accent | True (item 10). |
| Wide choice indent | True: choice text starts 34 px right of the prompt (item 11). |
| Offline empty state repeats the strip; orphan heading; wrong copy for replaced | True (item 5). |
| Small disclosure triangle | True, it is the native marker (item 12). |
| Replaced strip low contrast in light | Text passes (`#171614` on the tint). The real problems are the strip floating 24 px below the header and the orange status word (items 4, 13). |
| "This site outweighs the empty state on idle" | Backwards. The empty state is a 15 px centred headline in a 150 px block and outweighs This site, which is the only thing the user can act on when idle (item 5). |

Found in the shots and not in the QA notes: the 24 px gap between header and strip; the chevron hugging the name in Recent rows; two competing left edges (labels at 16, row content at 28); mono chips reading heavy and wide; Needs you sorted by age, which puts a 40-second submit approval third.

---

## Part 1. Polish

### A. Broken (do first)

**1. Expanded row overflows its card.**
Where: `style.css`, `.caller-body > div`, `.steps`, `.step`, `.stack`.
Cause: these are grids with an implicit `auto` column. `.step-row` is a flex button whose min-content width is the full unwrapped step text, so the column grows to the longest step (about 440 px) and `overflow:hidden` clips it.
Fix: add one rule after the Layout block:
```css
.section, .stack, .cards, .site, .card, .steps, .step, .caller-body, .caller-body > div { grid-template-columns:minmax(0,1fr); }
```
Check (`busy-one-*`): the preview's right border and its 12 px corner are visible, 12 px inside the card's right edge. Each finished step shows a duration at the right ("2.4s", "1.9s"). The "Opened theverge.com/…" step ends in "…". Nothing is cut by the card edge.

**2. Preview caption overlaps the preview.**
Where: `style.css` `.preview-caption`; `format.ts` `ago`.
Fix: delete `margin-top:calc(-1 * var(--s-2))` (the `.stack` gap of 4 px is the spacing). `ago()` returns "now" under 2 s, so the caption reads "theverge.com · now", not "· 0s".
Check (`busy-one-*`): 4 px of card background between the preview's bottom border and the caption.

**3. The running step is shown twice.**
Where: `CallerRow.tsx`, the `view.steps.slice(-shown)` list.
Fix: in an expanded row, leave out the entry that is running (`startedAt` set, `endedAt` unset). Line 2 of the row head is that step. Queued entries stay in the list.
Fixture fix, same item: `commaActivity` is stored newest first, but `asterickHistory` in `preview/fixtures.ts` lists the search before the later navigate, so the shots show the steps in the wrong order. Sort the built `history` by `endedAt` descending in `build()`.
Check (`busy-one-*`): "Reading article" appears once, in the head. The list shows two rows: "Searched …" above "Opened …".

**4. The system strip floats.**
Where: `style.css` `.strip`, `.strip-row`; `Header.tsx` copy.
Fix: `.strip { margin-top:calc(-1 * var(--s-5)); }` so it sits against the header hairline. `.strip-row { align-items:flex-start; }`. Shorten the replaced copy to "Another browser is connected. Agents are using that one." (two lines at 400 px; the header chip already says "Standing by").
Check (`offline-*`, `replaced-*`): no page background between the header line and the strip. The replaced copy is two lines.

### B. Hierarchy and density

**5. Empty Active.**
Where: `App.tsx` `EmptyActive`; `style.css`.
Fix:
- Connected and idle: one left-aligned line, "Nothing is using your browser." in 14/20 `--text-2`, padding `0 0 var(--s-1)`. No second line, no centring. New class `.empty-line`; `EmptyActive` stops using `.empty-state`.
- Offline, replaced, or paused-all with no active caller: do not render the Active section at all. The strip already says it.
Check (`idle-*`): the "This site" label sits at about y = 150 (was 252). Check (`offline-*`, `replaced-*`): no "Active" label and no "No agent can reach this browser." line; This site follows the strip after 24 px.

**6. Caller row line 1.**
Where: `CallerRow.tsx`; `lib/callers.ts` `lookOf`; `style.css`.
Fix:
- Drop the visible "Job run" chip. The briefcase already says it; add `<span class="sr-only">Job run</span>` after the icon and `title="Job run"` on it. "Background" and "New" chips stay, because they separate rows with the same name.
- `.chip { font:var(--t-label); }` (Geist 12/16 500, not mono). Applies to the This site chips too; about 15% narrower and no longer louder than the name.
- Chevron goes to the right edge in every row: `.caller-line .chevron { margin-left:auto; }` and `.caller-line .status-chip + .chevron { margin-left:0; }`.
Check (`busy-many-*`): the second row reads "Staff Engineer at Linear" in full. In Recent, the chevron for "Research scout" is at the right edge, in line with the chevrons above.

**7. Needs you: one open card, the rest as rows.**
Where: `NeedsYou.tsx`; `model.ts` `buildNeeds`; `style.css`.
Fix:
- Sort by urgency, then oldest first: (0) extension `submit` (it times out after 40 s), (1) engine items (a run is blocked), (2) `site`, (3) `protected`, (4) `new-caller`.
- The first item renders as a full card. Every other item renders as a collapsed `.need-row`: a button, 36 px, radius 8, `--attention-card` background (item 8), padding `0 var(--s-3)`, gap 8: owner icon 14 · name 13/18 500 `--text` (flex none, max 40%) · prompt 13/18 `--text-2`, one line, ellipsis · age in mono `--text-3`. Gap between items 4 px.
- Clicking a row opens it as the full card and collapses the previous one (accordion; the user's choice holds until that item is answered). When the open card is answered, the next in order opens.
- Show at most three rows, then a ghost button "Show {n} more".
- For a `submit` request the age slot shows the time left, "{n}s left", in `--attention`, counting down from 40.
Check (`needs-you-*`): top card is "Asterick wants to press "Submit application"…" with "28s left". Three 36 px rows follow (Ramp question, lever.co site access, New caller). The "Active" label is above y = 520 and the first Active row is fully visible.

**8. Quieter attention surface.**
Where: `style.css` tokens and `.card`.
Fix: new token `--attention-card`: dark `rgb(245 158 11 / 0.07)`, light `rgb(168 74 8 / 0.06)`. `.card { background:var(--attention-card); border:1px solid color-mix(in srgb, var(--attention) 24%, transparent); }`. Padding becomes `var(--s-3) calc(var(--s-4) - 1px)`. `--attention-soft` stays for the strip and chips.
Check (`needs-you-dark`): the card reads as a dark surface with an amber hairline, not a brown block; the primary button is the strongest colour on the card.

**9. Say what kind of request it is.**
Where: `NeedsYou.tsx` `Card` head.
Fix: after the name add " · {kind}" in `--text-3`: Approval, Question, Sign-in, Your turn, Site access, Submit, Protected field, New caller. For `submit` requests and engine approvals that match `SENDS_SOMETHING`, the kind word is `--attention` 500 and the head icon is lucide `Send` in `--attention`.
Check (`needs-you-*`): the open card's head reads "Asterick · Submit" with an amber send icon; the head of a site request (open it in `needs-site`, see fixtures) reads "Asterick · Site access" with the plain asterisk.

**10. Disabled primary button.**
Where: `style.css`.
Fix: `.btn-primary:disabled { background:var(--hover); color:var(--text-3); opacity:1; }`.
Check (`needs-question-*`): "Send" is a neutral grey button beside the outlined "Skip"; no green.

**11. Choice rows.**
Where: `style.css` `.choice`, `.choices`.
Fix: `.choices { margin:0 calc(-1 * var(--s-2)); }` `.choice { gap:var(--s-2); padding:var(--s-2); }`. The number now sits on the prompt's left edge and the text 22 px in (was 34). Min height stays 44.
Check (`needs-question-*`): the "1" is directly under the "R" of "Ramp asks…".

**12. Strip disclosure.**
Where: `Header.tsx` (offline strip); `style.css`.
Fix: give the `<details>` the class `disclosure` and put `<ChevronRight>` in the summary, as This site does. `.strip .disclosure > summary { color:var(--text); min-height:28px; }`.
Check (`offline-*`): a 14 px chevron, not a filled triangle, and the label is as dark as the strip copy.

### C. Finish

**13. Status and connection contrast.**
Where: `style.css`.
Fix: `.status-queued { border-color:var(--text-2); }`. In the header only, the word is never tinted: `header.top .status-chip { color:var(--text-2); }` and `header.top .status-chip:not([data-status="idle"]) { color:var(--text); }`. The dot keeps the colour.
Check (`busy-many-light`): the Waiting ring is as dark as the word beside it. Check (`replaced-light`, `offline-light`): "Standing by" and "Offline" are near-black with an amber or red dot.

**14. One left edge.**
Where: `style.css`.
Fix: `.caller { margin:0 calc(-1 * var(--s-2)); }` `.caller-head { padding:10px var(--s-2); }` `.caller-body > div { padding:0 var(--s-2); }` (open: bottom `var(--s-2)`). Row icons now sit at x = 16 with the section labels, and the hover surface bleeds 8 px each side. `.section-head > .btn-ghost { margin-right:-10px; }` and `footer .footer-row > .btn-ghost { margin-left:-10px; }` so "Clear" ends and "Open Asterick" starts on the 16 px margins.
Check (`busy-many-*`): the asterisk and briefcase icons, the "Active" label and "www.linkedin.com" share one left edge. "Clear" ends under the status column.

**15. Tighter section heads.**
Where: `style.css`.
Fix: `.section-head { min-height:20px; }` `.section-head > .btn { margin-block:-4px; }`.
Check (`busy-many-*`): 8 px between the "Active" label box and the first row's surface (was about 16).

**16. This site.**
Where: `ThisSite.tsx`.
Fix: show the host without a leading "www.". Caption becomes one sentence: "Password and card fields always stay off limits." The longer explanation moves to the `title` of the "Click and type" chip.
Check (`idle-*`): host reads "en.wikipedia.org" (see fixtures) and the caption is one line.

**17. Totals line.**
Where: `CallerRow.tsx`.
Fix: "{calls} calls · about {tokens} tokens · since {time}", tokens rounded to "15k" above 10,000. The exact character count goes in `title`.
Check (`busy-one-*`): one line, "14 calls · about 15k tokens · since 9:45 PM".

Left alone on purpose: section gap (24), card radius, button sizes, the footer pinned to the bottom.

---

## Part 2. The Run button

### Decisions

1. **One button, two jobs.** A 28 px round button starts an engine run on the page in front of the user. On a job posting one click applies. Anywhere else it opens a small popover: "Run a task on this page", free text. Same button, same icon, so Comma stays a general tool with no job-specific panel.
2. **It lives in the header**, at the left end of the right-hand cluster: `[Run] [needs badge] [connection] [pause]`. Why not a floating button bottom-right: Needs you cards put their primary action at the bottom right, and a floating button would sit on top of "Allow once". Why not in This site: that section is below the fold whenever a caller is expanded. The header is sticky, so the button is always one click away. Being leftmost in a right-aligned cluster, it can appear and disappear without moving the connection chip or the brake.
3. **One click on a job page, no confirmation.** The old quick action was one click. The run is Supervised by default, stops before submitting, shows up at once in Active with a Stop button, and the detection list is strict (known applicant-tracking hosts only), so a wrong start is cheap and visible. Everything slower (edit the goal, change mode) is in the popover, reached with Shift-click or the context-menu key.
4. **Icon is `Zap`**, not `Play`. `Play` already means "Resume agents" on the brake two buttons to the right.

### 18. `lib/job-page.ts`

```ts
/** True only for a posting on a known applicant-tracking host. URL only; no page read, no permission. */
export function looksLikeJobPage(url: string): boolean
```
Rules (https only, host compared lower-case):

| Host | Path |
|---|---|
| `*.greenhouse.io` | contains `/jobs/` |
| `jobs.lever.co` | two or more segments |
| `jobs.ashbyhq.com` | two or more segments |
| `*.myworkdayjobs.com` | contains `/job/` |
| `jobs.smartrecruiters.com` | two or more segments |
| `*.icims.com` | `/jobs/{digits}` |
| `*.jobvite.com` | contains `/job/` |
| `apply.workable.com` | contains `/j/` |
| `www.linkedin.com` | starts `/jobs/view/`, or starts `/jobs/` with a `currentJobId` query |

No generic "/careers/" guess: a false positive would start an application with one click. Add vitest cases for each row and for `linkedin.com/feed`, `greenhouse.io/` and an `http:` URL (all false).

### 19. `lib/run-start.ts`

```ts
export type RunMode = 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS';
export const APPLY_GOAL = 'Apply to the job on this page using my profile. Fill every field, upload my resume, and stop for my approval before submitting.';
export async function startRunHere(tab: { id: number; url: string }, goal: string, kind: 'apply' | 'task', mode: RunMode): Promise<RunSummary>
```
In order:
1. `rememberTab(tab.id, USER_CHOSEN_PURPOSE)`. This is what makes the run use this tab: `runTab` adopts a tab with that purpose for two minutes. Always do it, not only when no tab is current.
2. `apiJson('/v1/agent/runs', { method:'POST', body: JSON.stringify({ goal, mode }) })`, returns `{ run }`.
3. Write `commaRunLabels[run.id] = { label, kind, at }` to `storage.local` (keep the newest 20). Label: apply is "Apply on {host without www.}"; task is the goal's first 60 characters. Needed because the engine titles the run with the first 80 characters of the goal, which makes a poor row name.

Mode is read from and written to `storage.local` key `commaRunMode`, default `SUPERVISED`.

`lookOf(owner, record, label?)` in `lib/callers.ts`: when a label exists, the name is `label.label`; kind `task` uses icon `zap` and sr-only word "Task"; kind `apply` keeps the briefcase.

Known limit, not fixed here: if the engine queue is full and the run starts more than two minutes later, the adoption window has passed and the run opens a blank tab.

### 20. A started run appears at once

Where: `data.ts` `useEngine`; `model.ts` `buildOwners`; `App.tsx`.
- `useEngine` returns `started(run)`, which puts the returned summary into `runs` without waiting for the 5 s poll.
- `buildOwners` today lists only owners with a caller record, so a run is invisible until its first tool call. Add: for every engine run in `ACTIVE_RUN_STATUSES` with a `commaRunLabels` entry and no caller record, emit a view with status `waiting`, line "Starting…", no steps, zeroed totals (the totals line is hidden while calls = 0).
- After `startRunHere` resolves: `setChosen(run.id)`, scroll the row into view (`block:'nearest'`), and move focus to its `.caller-head` button.

### 21. `RunButton.tsx`, rendered first in `.top-actions`

Needs the active tab's id as well as its URL: turn `useActiveUrl` into `useActiveTab(): { id?: number; url: string }`.

**Shown when** the active tab is `http:` or `https:` and not `isInternalTestOrUiUrl(url)`. Otherwise not rendered.

**Look.** `.run-btn`: 28 x 28, `border-radius:999px`, icon `Zap` 16 px, stroke 1.75.

| State | Style | Tooltip and `aria-label` |
|---|---|---|
| Ordinary page | `border:1px solid var(--line)`, icon `--text-2`; hover `--hover` background, icon `--text` | "Run a task on this page" |
| Job page | `background:var(--accent)`, icon `--on-solid`, no border; hover `color-mix(in srgb, var(--accent) 88%, var(--text))` | "Apply to this job · {Mode}. Shift-click for options" |
| Popover open | as its page type, plus `aria-expanded="true"` and a `--hover` ring `box-shadow:0 0 0 3px var(--hover)` | same |
| Starting | icon replaced by the 14 px `.spinner`; `aria-busy="true"`; clicks ignored | "Starting…" |
| Engine not connected | `opacity:.4`, `aria-disabled="true"`, still focusable | "Start the Asterick engine to run tasks" |
| Paused (all) | same as above | "Resume agents to run tasks" |
| Tab already in use by an active caller or run | same as above | "{Name} is already using this tab" |

No pulse and no attention colour on a job page: amber means "needs you" and pulsing means "live". The change between ordinary and job style cross-fades over `--dur-panel`.

**Click.**
- Job page: `startRunHere(tab, APPLY_GOAL, 'apply', savedMode)` immediately.
- Ordinary page: open the popover.
- Shift-click, the context-menu key, or ArrowDown while focused: open the popover on any page. On a job page the goal field is pre-filled with `APPLY_GOAL`.
- Failure (the POST rejects): open the popover with the goal kept and a `--danger` caption under the field, "Couldn't start. {message}".

**Popover** (`.run-pop`, `role="dialog"`, `aria-label="Run a task on this page"`): `position:fixed; top:48px; left:var(--s-4); right:var(--s-4)` (12 px under 340 px), `z-index:6`, radius 12, `--surface-2`, padding 12, gap 8, shadow as `.menu`, enters with the 180 ms `rise` (fade only with reduced motion). Contents, top to bottom:
1. "On {host}" in mono 12/16 `--text-3`, one line, ellipsis.
2. `<textarea class="field">`, 2 rows growing to 5, `height:auto; padding:6px 10px`, placeholder "What should an agent do on this page?", focused on open. Enter runs; Shift+Enter adds a line.
3. One row: a native `<select class="field">` at 28 px, width auto, with Assisted, Supervised, Autonomous; then, pushed right, `Button` primary `sm` "Run", disabled until the goal has three characters (the engine's minimum).
4. One caption line in `--text-3` for the chosen mode: "Fills the form only. You review and submit." / "Does the work and asks you before submitting." / "Runs end to end without stopping."
5. On an ordinary page only: a ghost `sm` button with `Briefcase`, "Apply to the job on this page", which starts the apply run at once. This is the way in for job pages the host list does not know.

Escape or a click outside closes it and returns focus to the button. Tab cycles inside it. Changing the active tab closes it.

### 22. Preview harness

Where: `preview/fixtures.ts`, `preview/boot.ts`, `preview/fake-browser.ts`, `preview/shoot.mjs`.
- `Scenario` gains `click?: string[]`: CSS selectors that `boot.ts` clicks in order, one per animation frame, after the panel has rendered. `shiftClick?: string` does the same with `shiftKey`.
- `fake-browser.ts`: `tabs.query` returns a `title`; `POST /v1/agent/runs` answers `{ run: { id:'run_new01', kind:'browser_agent', title: goal.slice(0,80), status:'queued', result:'' } }` and adds it to `scenario.engine.runs`.
- The default `activeUrl` becomes `https://en.wikipedia.org/wiki/Comma`, so the existing shots show the ordinary button.
- New scenarios, all added to `all` in `shoot.mjs`:

| Scenario | Setup | Shows |
|---|---|---|
| `on-job-page` | idle, `activeUrl` `https://boards.greenhouse.io/stripe/jobs/5731204` | accent button |
| `run-popover` | idle, `click: ['.run-btn']` | popover on an ordinary page |
| `run-started` | `on-job-page` plus `click: ['.run-btn']` | the new run in Active |
| `needs-question` | `needs-you` with only the Ramp question | items 10, 11 |
| `needs-site` | `needs-you` with only the lever.co site request | item 9 |

In `needs-you`, change the submit request's `ago` to `12 * SEC` so the countdown reads "28s left".

Checks:
- `idle-*`: a 28 px outlined circle with a bolt, left of the connection chip; the chip and pause button are where they were before this work.
- `on-job-page-*`: the same circle filled with `--accent`; nothing else on the panel differs from `idle`.
- `run-popover-*`: popover under the header, 16 px side margins, "On en.wikipedia.org", an empty field with the placeholder, "Supervised" selected, "Run" grey (item 10), the Apply shortcut at the bottom.
- `run-started-*`: Active holds one open row, briefcase icon, "Apply on boards.greenhouse.io", status "Waiting", line "Starting…", a Stop button, and no totals line; the button is back to its idle accent style.
- `offline-*`, `replaced-*`: the button is at 40% opacity.
- At 320 px (`--window-size=320,900`, run once by hand): the header fits on one line with badge, "Connecting…" and both buttons.

### Accessibility

- The button is a real `<button>`; `aria-haspopup="dialog"`, `aria-expanded`, and `aria-disabled` instead of `disabled` so its reason can be read with the keyboard.
- A started run is announced through the existing polite live region: "Started: {label}".
- Contrast: bolt on the accent fill is 5.5:1 in light (`#fff` on `#047857`) and above 9:1 in dark (`#161514` on `#34d399`).
- 28 px target with 8 px gaps, as the brake beside it.

## Build order

1. Items 1 to 4 (broken layout). Reshoot; every later check depends on the expanded row being right.
2. Items 5 to 12.
3. Items 13 to 17.
4. Items 18 to 20 (logic, with vitest for 18).
5. Items 21 and 22, then reshoot all scenarios in both themes.
