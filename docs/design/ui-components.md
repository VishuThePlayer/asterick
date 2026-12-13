# UI, component by component (2026-12-13)

The running log of the second pass. The shell and the calm of `ui-revamp-critique.md` stay. What changes: each component now runs on code taken from the reference libraries, not on ideas borrowed from them. One entry per component, written before it is built and corrected after its screenshot. Screenshots are in `%TEMP%\xpr-shots\components\<tab>-<component>.png`.

## How library code comes in

Everything adapted lives in `ui/src/kit/`, one folder per source, and every file starts with where it came from, its licence, what was kept and what was changed.

| Folder | Source | Licence | How it arrives |
|---|---|---|---|
| `kit/arc/` | Arc, uiarc.dev (`kuratlielia/uiarc`) | MIT | `.tsx` plus a CSS module on `motion` and lucide, which is our stack. Its tokens are renamed to ours as each file is taken (`--foreground` to `--text`, `--border` to `--line`, and so on), so there is one vocabulary |
| `kit/affect/` | affectUI (`flohoeller/affectui`), free items | MIT | Single-file components with plain CSS and no dependencies |
| `kit/transitions/` | transitions.dev (`Jakubantalik/transitions.dev`) | Its own: free to use, copy and modify; the library is not redistributed | The published CSS recipes, driven from small React wrappers |
| `kit/evil/` | EvilCharts (`legions-developer/evilcharts`) | MIT | Recharts components with Tailwind classes |
| `kit/board/`, `kit/be/`, `kit/kobra/` | BoardUI, beUI, Kobra's free items | MIT, MIT, personal use (allowed by the owner) | Tailwind components |

**Tailwind v4 is in, as a guest** (`kit/tailwind.css`). It has no preflight, its palette is emptied and refilled from our variables, and shadcn's colour names are aliases of the same variables. So a pasted class string such as `text-muted-foreground border-border` comes out in our ink, and `bg-blue-500` does not exist. Our own resets moved into `@layer base`; every older stylesheet is unlayered and still wins on its own elements. Nothing on an existing page moved when it was added (checked by screenshot).

HorizonX is paid: nothing of it is copied; where its restraint is the model, the piece is built here. bencho.dev's free blocks are MIT, but its code pane sits behind a free sign-up, which was not made (listed at the end).

## One token change, from the contrast check

Measured with the composited colours (script: `%TEMP%\xpr-work\contrast.py`):

| Ink | Before, light / dark | After, light / dark | Worst ground |
|---|---|---|---|
| `--text` | 16.7 / 15.3 | same | 11.9 (the raised pill, dark) |
| `--text-2` | 5.5 / 6.8 | 7.2 / 7.9 | 5.8 |
| `--text-3` | **3.0 / 3.8** (fails AA as text) | 4.8 / 5.2 | 4.6 (a hovered row) |
| `--accent`, `--attention`, `--danger` as text | 5.5, 5.0, 6.3 / 8.4, 8.1, 6.7 | same | 4.6 (amber on a hovered row, light) |

`--text-3` set every line of metadata at 12 px and failed AA in both themes. Its alpha went from 0.47 to 0.62 (light) and 0.44 to 0.54 (dark), and `--text-2` moved up with it so the three steps stay apart. Hairlines (`--line`, 1.2:1) stay decorative: no control depends on a hairline alone to be found.

---

# X Manager › Today

## 1. Header: the readout and Stop everything

- **Job.** On every X Manager tab: say what runs by itself, and stop all of it in one press.
- **Seen first.** The title, then the readout. Stop is the only thing in red, and only while something runs.
- **Space.** One row: title left; right, in reading order, a pause with Resume (only when paused), the dry-run tag, the readout, Stop. Readout and button are both 32 px tall on the 8 px grid, 12 px apart. Tabs sit 12 px under.
- **Colour.** The readout is a hairline capsule, not a filled track: a fill is kept for controls, and this only reports (each part is a link to where it is changed). Label in `--text-2` (7.2:1), the state word in `--text` 500. Shape before colour: ring = off, square = Draft, green dot with a soft halo = runs by itself, amber diamond = paused. Dry run is a dashed tag, because nothing in a dry run is real. With both channels Off and reading off, Stop falls back to ink and turns red only under the pointer.
- **States.** Loading: "Reading the state…" in the capsule. Error: the same place, in amber. Paused: reason and Resume before the readout. Stop: idle, "Stopping" with a spinner, "Stopped" with a drawn tick for 2.4 s. Focus keeps the 2 px ring; Stop stays focusable while it works.
- **Motion.** A mode word changes with transitions.dev's text swap (150 ms, 4 px, 2 px blur). Stop's label crossfades and its width follows on a spring without overshoot. Both stop under `prefers-reduced-motion`.
- **Library.** `kit/arc/ActionButton.tsx`: Arc's Action Button (MIT), wearing our `.btn` skin. `kit/transitions/TextSwap.tsx`: transitions.dev "Text states swap".
- **Kept.** Stop everything, Resume for a channel and for reading, the links to Today and Setup, the tooltips.

## 2. Off, Draft, Auto with the day's meter

- **Job.** Set what a channel may do by itself, and show how much of the day's cap is used.
- **Seen first.** The section heading; then, on the same rule, the meter and the mode. Before, the heading and a second "Posts …" line said the same thing twice; the control now sits in the section head and one row is gone.
- **Space.** Head row 44 px: heading left; right, the meter (a 56 px bar, the count) 16 px from the switch (three 28 px options in a 32 px track). Under the rule, one line: the sentence for the mode in `--t-ui`, then the facts in `--t-caption`. The first fact is always shown; the rest come on hover or focus.
- **Colour.** The switch is the one filled control: a `--hover` track with the raised pill (`--pill-face`). Off and Draft are ink; Auto in force is green with the running dot, the only green in the head. The bar's first segment is ink (sent), the second ink at 38% (drafts waiting for him), free space is the track. At the cap the bar and the number turn amber and the title says so. Label text 7.2:1, the chosen option 16.7:1 (light).
- **States.** Loading: a skeleton the size of the switch and "Reading its state…". Error: the sentence in red. Option unavailable: dimmed, with the reason as its title. Busy: the track at 70%. Asking for Auto: a row grows in under the line with what Auto will do, "Keep Draft" and "Turn on Auto" (focused). Paused or fell back: an amber line with Resume.
- **Motion.** The pill glides on Arc's morph spring (0.42 s, no bounce). The count rolls digit by digit; the bar's segments are transforms on springs and push each other along. The sentence changes with the text swap. The Auto question grows in 250 ms and leaves in 150 ms.
- **Library.** `kit/arc/SegmentedControl.tsx` (Arc Segmented Control, MIT) behind both `ui/ModeSwitch` and `ui/SegmentedControl`, so the Log filter, the story history filter and Job Manager's filters use it too. `kit/arc/Meter.tsx` (Arc Usage Meter, MIT, cut to one line).
- **Kept.** Arrows move the focus only and Enter or Space chooses (a mode may send things); the Auto question; the reasons on unavailable options; Resume; the links to Limits and to who gets Auto.

## 3. Build-in-public story card

- **Job.** One story that waits for him: read the versions, take one, approve and schedule it, or send it back with a note.
- **Seen first.** The title and, under it, one sentence with a shape saying where the story stands and when it goes out. Then the versions side by side. The one filled button is "Approve and schedule", and it exists only when there is a draft to approve.
- **Space.** A card with 24 px padding and 16 px between parts. Versions in columns of at least 17 rem, 12 px apart, each on the page ground inside the card (one step of tone, no outline). Each version: a 34 px head (key, format, verdict, score ring at the right edge), the words in serif 16/24, the actions pinned to the bottom so the three rows of buttons line up. Before, five folds were scattered above and below the versions at one weight; now everything behind the versions is one accordion under them, in the order it happened.
- **Colour.** Ink only. The version in the draft wears a 1.5 px ink ring; a verdict that passed is ink with a small green tick, "Did not pass" is tertiary ink (4.8:1). The score ring is tertiary until the mark clears 8.5, then full ink: a weight, not a hue. The stretch from 8.5 to 10 is drawn stronger on the track, so the target is visible before any number is read. Amber only on a status line that needs him.
- **States.** Rejected, nothing passed, held, will post, scheduled, posted: one status line each, with a shape (square, amber dot, green running dot, ring, tick). Rewriting: a spinner line. Editing: the version's words become a textarea with the count, Cancel and Save (Ctrl+Enter, Esc). Retry: the note box with reason chips. Locked after posting: the buttons are disabled. Focus: the card and each version take the ring.
- **Motion.** The chosen ring glides from one version to the next (a shared layout element on the morph spring). Score rings fill once when seen, slower, without overshoot. Accordion panels follow their content's height on a spring, the content settling 6 px with a 2 px blur. Notes open on the grid-row fold. Reduced motion lands everything in one step.
- **Library.** `kit/arc/Accordion.tsx` (Arc Accordion, MIT; Radix taken out, several panels may be open, a panel can fetch when opened). `kit/arc/ScoreRing.tsx` (Arc Gauge, MIT, at the size of a mark, with the bar as a zone). The gliding ring is the technique of Arc's Segmented Control and Radio Cards.
- **Kept.** Keys 1 to 3, E, R, T, H, S and the arrows; Use this one, Edit, Write again per version; Retry with a reason; Hold or Release, Post now, Approve and schedule, Reject story; "I cancelled it"; the plan (open by itself while nothing is chosen), each retry with its plan and versions, the strict editor's verdicts, earlier rounds with Use this one, why this story, the facts, the steps.
- **Changed place.** The status chip beside the title is gone: the status line says the same and now carries the shape. The plan and the retry notes moved from above the versions to the accordion under them.

<!-- today: entries 4 to 7 go above this line -->

---

# X Manager › Posts

## 1. Scheduled on X

- **Job.** Say what X holds and when it will publish each post, and give the two ways out: cancel it on X, then tell Asterick it was cancelled.
- **Seen first.** The words of the post, because they are the largest thing in the row and they are what will be public. The time is read before them, at the left, in the weight of a label.
- **Space.** One row per post, soonest first. Three columns on one grid: the time (10.5 rem: the day in words while it is near, "Today 09:36", and under it how long is left), the words (up to 45 rem, three lines, then "Read it all"), the two actions at the right edge. A ring on a hairline at the far left joins the rows in the order they go out. Rows are 8 and 12 px apart; nothing is boxed. Before, the post was one clipped line of grey sans that grew to four lines under the pointer and pushed the page down.
- **Colour.** Ink only. The time is `--text` 500 (15.3:1 dark, 16.7:1 light), the countdown `--text-3` (5.2 / 4.8), the words `--text` in Source Serif 16/24 because they will be published. The ring is the "X holds it" shape from the status vocabulary. The actions are ghost buttons in `--text-2` (7.9 / 7.2).
- **States.** Loading: two lines in the shape of a row. Error: one red sentence with "Try again". Empty: "Nothing is scheduled." and the link to X's own list. A post whose time has passed says "X should have sent it" where the countdown was. "I cancelled it" shows a spinner while it is sent and the row leaves when the list is read again.
- **Motion.** The ring pops and the line draws toward the next row the first time the list is seen, a beat apart per row. "Read it all" opens the text on one progress value: height, the fade over the last line and the chevron move together (500 to 600 ms out, 400 to 450 ms back). A post that is added slides in and the rest move down. Reduced motion lands each in one step.
- **Library.** `kit/arc/Timeline.tsx` (Arc Timeline, MIT), running forward in time, without day groups. `kit/arc/ExpandableText.tsx` (Arc Expandable Text, MIT).
- **Kept.** Cancel on X (opens X's scheduled list), I cancelled it with its tooltip, the link to X's list when nothing is scheduled, the count in the jump links.
- **Why the actions are always shown.** The rule is that row actions wait for the pointer. This list is one or two rows (the cap is two posts a day) and its actions are how a post is stopped, so they stay in view, as quiet text.

## 2. Log rows

- **Job.** Every send, skip and failure, newest first: find the one that went wrong, and open any row to see the post as X shows it and each step behind it.
- **Seen first.** The red rows, because they are the only colour, and then the day they belong to. A posted reply is a grey tick and no word. Before, every row carried a status word in its own column, so seven "Posted" stood beside two failures at the same weight.
- **Space.** Rows of 40 px under a day label ("Today", "Yesterday", then the date) that stays pinned while its rows scroll. One line: the state's shape on a hairline, what it was (11 rem), the state in words only when it is not the usual one and then the post or the reason, "by you", the time, a chevron. The filter is one segmented control above; "Show all N" under the first twelve rows. An open row keeps its line and shows, indented under it: the post or the two posts as X shows them, the steps, and "Open on X".
- **Colour.** Ink. What it was is `--text`, the words `--text-2` (7.9:1 dark, 7.2 light) and `--text` under the pointer or when open. A failure's cross and words are `--danger` (6.7 / 6.3), a draft that waits for him is an amber dot and amber words (8.1 / 5.0). A skip and a dry run are a square and a dashed ring in `--text-3`, with their word in 500. Times and counts are `--text-3` (5.2 / 4.8). Inside a row, the providers that were passed over were amber on every step; they are facts, not something he must act on, so they are `--text-3` now.
- **States.** Loading: four lines in the shape of rows. Error: one red sentence with "Try again". Empty: one sentence (nothing yet, no dry-run rows, or nothing under this filter). A row under the pointer or open sits on `--hover`. Focus is the 2 px ring on the row.
- **Motion.** Markers pop and the line draws down the first time rows are seen. A row opens on a height spring with the content settling 4 px; its steps then appear one after another. A row that arrives while the page is open slides in at the top, the rest move down and it is read out to a screen reader; the day's counts roll. A filter or "Show all" replays nothing. "9 min" becoming "10 min" rises in place. Reduced motion: everything lands in one step.
- **Library.** `kit/arc/Timeline.tsx` (Arc Timeline, MIT) for the log and, inside a row, for the steps (`x/StepTimeline.tsx`, in the order they ran, with the clock). `kit/arc/SegmentedControl.tsx` (already in) for the filter.
- **Kept.** The five filters; Show all; arrows, Home and End between rows and Enter or Space to open; each state's explanation as a tooltip on its shape and its word; "by you" with its tooltip; the posts as cards; every step with its time, who served it, who was passed over, its details and the tries of a write round; Open on X; Cancel on X and I cancelled it on a scheduled row.
- **Changed place.** The counts left the filter, where "the counts are today's" had to explain them: each day's label now says what the day came to ("30 sent, 5 skipped, 5 failed"). The time moved from the first column to the row's end, and a step's time likewise. A scheduled row says "Scheduled for …" in words where the first column said "for …". A step's details open from the row itself ("4 details" and a chevron) instead of a line under it.

## 3. Views chart

- **Job.** Show which days' posts were seen, over the last 28 days, and which day did best.
- **Seen first.** The tallest bars; the caption names the best day and its number, so the answer is in words before the chart is read.
- **Space.** Caption row (title left, "last 28 days, best Dec 10 with 16.8K" right), then a 200 px plot the width of the section, then the fold "As a table". No box. Bars are at most 24 px wide, square on the baseline and rounded 4 px at the data end. The x axis has one label a week, counted back from the newest day, which is called "Today". The y axis has four compact values.
- **Colour.** One series, one ink: 72% of `--ink` on the page ground (about 8:1 dark, 9:1 light against the ground). No legend. Grid lines are dashed hairlines on the value axis only; tick text is `--text-2`. Today's bar is hatched with an outline, because the day is not over. Under the pointer the bar stays at full strength and the others fall to 40%.
- **States.** No post with views: one sentence instead of the plot. While the chart's code loads: a block of the plot's height. Hover or arrow keys: a tooltip with the day, the exact views and the number of posts behind them ("Dec 13, today so far" for today). Keyboard focus draws the 2 px ring around the plot.
- **Motion.** Bars grow from the baseline left to right once, within about a second, and never replay on hover. The tooltip glides between bars in 200 ms. Reduced motion: no grow-in.
- **Library.** `kit/evil/BarChart.tsx`, `kit/evil/chart.tsx`, `kit/evil/tooltip.tsx`: EvilCharts' Recharts bar chart with its container and tooltip (MIT, (c) Gurbinder), Tailwind classes kept and read through our theme.
- **Kept.** The title and the best-day note, the tooltip's facts, the same numbers as a folded table, the empty sentence.

## 4. Post table and the breakdown tables

- **Job.** Order his posts by any figure (views, standing, likes, replies, when, who wrote it) and open one for its numbers; the same for the small tables of the breakdown.
- **Seen first.** The sorted column: its heading turns to ink with an arrow and a faint tint runs down it.
- **Space.** Ruled rows as before (40 px, 36 in the breakdown). "Your posts" shows twelve rows in the order in force, then "Show all N". The breakdown is two tables across, each under a small heading; the three lists (top posts, follows, mix) are tables too.
- **Colour.** Ink. Headings `--text-3`, the sorted one `--text`; the tint is 3.5% of ink on the ground; a hovered, focused or open row 5.5%.
- **Motion.** The arrow fades in and flips on a spring; rows glide to their places (up to sixty rows, above that they swap); column widths are held while they move. Reduced motion: no glide.
- **Library.** `kit/arc/SortableTable.tsx` (Arc Sortable Data Table, MIT) is the engine of `ui/DataTable.tsx`; a column opts in with `sort`. Tables without it (Job Manager, Settings) look as they did.
- **Kept.** Row click and Enter to open a post, Refresh from X, loading, error with Retry, the empty sentence, every figure and tooltip of the old tables.

## Status of this tab (stopped early on the owner's word)

- **Done and committed:** 1 Scheduled list, 2 Log rows (and the steps inside a row), 3 Views chart, 4 Tables.
- **Entry 4 was not polished after its first screenshot:** the breakdown's small headings come out too heavy (they should be `--t-ui` 500), and the note under "Follows gained" needs a check.
- **Not started:** 5 Stat figures (Arc metric-card, animated-counter, sparkline: nothing is in `kit/` yet); 6 the jump nav, Story history, Old drafts (its two-column grid overlaps: `.sg-item` needs `grid-template-columns: minmax(0, 1fr)`), the ship-log button.
- **For the merge:** x.css no longer has the old `.step` rules. They also matched Job Manager's run log (`li.step`), so that list changes once this lands.

<!-- posts: entries go under this heading -->

---

# X Manager › Setup

<!-- setup: entries go under this heading -->

---

# Shell

<!-- shell: entries go under this heading -->

---

# Chat

<!-- chat: entries go under this heading -->

---

# Projects, Skills, Settings, Job Manager

<!-- rest: entries go under this heading -->

---

# Left over, and sign-ups not made

<!-- end -->
