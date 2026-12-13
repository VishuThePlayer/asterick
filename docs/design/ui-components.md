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

## 4. Reply approval card

- **Job.** One reply that passed every check and waits for a yes or a no.
- **Seen first.** The words that would go out (serif 17/26), under the post they answer. Then the decision at the foot: Dismiss and Send, both always visible, because an approval is a yes or a no and the no should not hide behind a hover.
- **Space.** At most two cards across (26 rem minimum). Inside: the record line (who, when; the time left at the far end), the post quoted behind a 1.5 px rule and clamped to two lines, the reply, a 28 px row of other drafts and tools, then a 48 px last row over a hairline. 16 px side padding throughout; the middle alone changes height.
- **Colour.** Ink. The quoted post is `--text-2` (7.2:1) behind the rule so "theirs" and "mine" differ by face, size and position, not by a box. The time left turns amber in the last ten minutes. Send is the one filled button of the card. The receipt's tick sits on the green wash: the one place green appears, and only after it is sent.
- **States.** Other drafts: a row of small buttons, the one shown filled. Editing: click the words or press E and they become a field in the same box, so nothing moves; it grows with the text; the hint says "Ctrl+Enter sends, Esc is done"; the count shows from 240 characters and turns red past 280 with Send disabled; an edited draft says so and gains a "back to the draft as written" tool. Writing again: the tool spins and a task line shows. Sending: the draft dims. Sent: the card folds to one line, "Sent under @handle". Dismiss: the last row asks why, with the five reasons, No reason and Keep it. Details: the kind, reach, count, the link to the post and the steps.
- **Motion.** The middle follows its content's height in 360 ms on the shared curve; a newly chosen draft fades in over 280 ms; the receipt rises 4 px. Reduced motion removes all three.
- **Library.** `kit/affect/DraftCard.tsx` + `draft-card.css`: affectUI's Email Draft (MIT), with the email parts (recipient menu, attachment) taken out and every slot ours.
- **Kept.** Ctrl+Enter, E, R; the choice of draft; Write again; Dismiss with a reason; Details with the steps; "Already replied from X?"; the amber time left with its tooltip.
- **Changed place.** Edit, Write again and Dismiss were icons that appeared on hover; Dismiss is now a visible button beside Send and the other two sit under the words. Editing no longer has Done and Cancel: the words are simply edited, and one tool goes back to the draft as written.

## 5. Fresh-post row

- **Job.** A fresh post with no reply ready: decide in one line whether to have options written, look closer, or dismiss it.
- **Seen first.** Who, then what they said, on one 44 px line; at its end the time left and the one button ("Write options", or "3 options" once written).
- **Space.** Rows under hairlines, no card. The title takes the room that is left and truncates; the end of the row keeps its width, so the time and the button line up down the list. A layout bug went with the rebuild: rows ran 62 px past the column because the list's grid let a long post set its width. Opened, the body is indented 22 px under the name and capped at 42 rem.
- **Colour.** Name in `--text` 500, the post in `--text-2`, the time in `--text-2` tabular (amber in the last ten minutes, and the whole line fades to 70% once the post is over an hour old). The button is the secondary one: nothing here is the primary action of the view.
- **States.** Folded and open (it opens by itself while a task runs, when one failed, and while a reply is looked for on X). Hover or focus: the row's title gets the hover ground and Dismiss appears before the time. Writing: the button spins and the row opens. Dismissed: the end of the row becomes "Dismissed" with a tick for 1.1 s, then the row folds away in 460 ms and only then leaves the data, so the list closes over it without a jump.
- **Motion.** Body: grid rows 0fr to 1fr in 420 ms with the content fading in after 80 ms. Row leaving: 460 ms. Chevron turns in 250 ms. All off under reduced motion (the row then leaves as soon as the confirmation has stood).
- **Library.** `kit/affect/DecisionInbox.tsx` + `decision-inbox.css`: affectUI's Decision Inbox (MIT). Its white card and its fixed pair of answers are gone; the row mechanics are its own.
- **Kept.** Everything in the opened row (the post as on X, the options with Edit and Send, Write again, Draft a quote, what the writer saw in the pictures, the steps, "Already replied from X?"), Dismiss on hover or focus, the tooltips on the time.

## 6. Paste-a-link box

- **Job.** Get reply options for any post on X by its link.
- **Seen first.** One field, 40 px, with a link mark at its head and its button inside at its end. It is the only text field on Today, so it is a step larger than a 32 px control and sits on the card tone.
- **Space.** Capped at the reading column (45 rem). The button is inside the field, 6 px from its edge, so field and action read as one object and the row has no loose button beside it. The message, when there is one, is one line under it; results (the post, the options with "Reply on X") follow below as before.
- **Colour.** Hairline at rest, `--text-3` on hover and focus with a 3 px soft halo. The button is a ghost while the field is empty and turns to ink once there is something to send: the field arms it. Refused: the hairline and the message are red (6.7:1 dark, 6.3:1 light).
- **States.** Empty (button disabled), typed (button ink), working ("Reading the post" with a spinner, the button keeps the focus), done ("Options below" with a drawn tick, the field clears), refused. A link that is not a post on X is refused before anything is sent: the field shakes once and says what a post link looks like. A failure from the server is said in the same place. Typing again clears the message. Enter presses the button.
- **Motion.** transitions.dev's error shake: 6 px, four legs of 80, 60, 80 and 60 ms, each on its own curve; the message fades in 280 ms. The button's label crossfades and its width follows on a spring. Reduced motion: no shake, the message simply appears.
- **Library.** `kit/transitions/transitions.css`: transitions.dev "Error state shake" (its own licence). `kit/arc/ActionButton.tsx`: Arc Action Button (MIT).
- **Kept.** The request and its results, the task line while it works, the note on what the writer could not see.
- **Changed.** A link is now checked in the page first (x.com or twitter.com, ending in /status/ and a number); before, anything typed was sent and the server answered.

## 7. "On X now" list

- **Job.** Say what of his is in flight on X: a post Asterick is looking for, one it could not find, one it found and is unsure of, one just confirmed; and his own posts in their first hour.
- **Seen first.** The shape and the two or three words that name the state ("Not seen on X yet", "Is this your post?", "Checking X…", "Posted"), then the first line of the post. The answers stand at the end of the row.
- **Space.** One row per post under a hairline, 10 px above and below, the mark in a 24 px column so first lines align. A second quiet line only when there is something to say (why it was not found, when the next check is). A form or the older versions open under the line, inside the row. The whole section is absent when there is nothing in flight.
- **Colour.** The mark carries the state: amber square and amber title for the two that need him, green running dot while it checks, a grey tick for "Posted" (a tick that says only "done" is not coloured). The amber left bar and the tinted row ground are gone: the title's colour and the shape say it once.
- **States.** Needs you (two kinds), checking, posted. A posted row stays ten seconds, then folds away in 460 ms instead of vanishing. Buttons show their own spinners. "Mark as posted" opens its link field in the row.
- **Motion.** The fold-away only. Reduced motion: the row leaves at once.
- **Library.** `kit/affect/DecisionInbox.tsx`: `DecisionItem`, the row of affectUI's Decision Inbox (MIT) for a decision with nothing to open.
- **Kept.** Check now, Check again, Open composer, Mark as posted (with or without the link), I didn't post it, Yes that's it / No, View on X, Restore versions, the other versions fold, the reasons for a failed read, "Your live posts" with Refresh numbers and Open on X.

<!-- today: entries 4 to 7 go above this line -->

## 8. Today leftovers: folds, pasted-link results, live posts

- **Folds of an opened fresh-post row.** "What the writer saw in the pictures" and "How this was made" are one `kit/arc/Accordion` ("Behind this post"); the reading state is the row's quiet figure; the steps load only when "How this was made" opens (content as a function of `open`, as on the story card). `Work` (also under each old draft) is the same accordion row.
- **Pasted-link results.** One `kit/affect/DraftCard` per pasted post: the handle and its views and replies as the record, the post quoted behind a rule, the options as variants (Reaction, Take, Add, Question), the words edited in place, "Reply on X" as the ink button (an edited reply opens X with the edited words); what the writer could not see stays under it. A post whose every option broke the rules keeps the one sentence.
- **Your live posts.** `DecisionItem` rows (`kit/affect/DecisionInbox`): a running dot, the first line as the title, "12 min · 340 views · 3 replies" as the note, Open on X at the end; "Refresh numbers" is an `ActionButton` in the sub-head ("Reading X", "Up to date").
- **Not seen with data.** The fixture had no pasted link and no post under an hour old, so these two were checked by type and build only; the sent-reply receipt and the amber rows of On X now are still unseen with real data.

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

## 5. Stat figures

- **Job.** Say at a glance how his posts are doing: median views, impressions, engagement, followers.
- **Seen first.** The four figures in one row, 24/28 500 tabular.
- **Space.** No boxes and no rules: label (`--t-meta`) over figure over one caption line; columns `minmax(11rem, 1fr)`, 24 by 32 px gaps. Followers carries a 72 by 28 sparkline at the right of its figure.
- **Colour.** Label `--text-3`, figure `--text`, change `--text-2`. The direction is an arrow (▲ ▼) and words ("up 12% on the previous 28 days"), never green or red; the median's change turns amber only when reach fell. Sparkline 1.5 px in `--text-2`, 3 px end dot.
- **States.** A figure that is missing prints "–" and no change; a change without a base prints nothing. Loading: the four real labels over 24 px skeletons, then the chart's skeleton.
- **Motion.** Figures roll on digit wheels to a new value; the sparkline draws once when seen, then the dot lands. Reduced motion: both are simply there.
- **Library.** `kit/arc/MetricCard.tsx` (Arc metric-card, MIT) and `kit/arc/Sparkline.tsx` (Arc sparkline, MIT); the wheels are `Ticker` in `kit/arc/Meter.tsx`, which now rolls a formatted string ("32K", "0.2%") the way Arc's animated-counter keys one.
- **Kept.** Every figure, its tooltip and the reach-fell sentence; the breakdown's second row of figures uses the same piece. The breakdown's table headings are now `--t-ui` 500 in ink.

## 6. Jump nav

- **Job.** Get to any part of the long Posts page, and see where he is in it.
- **Seen first.** The section in view, in ink with a 1 px underline.
- **Space.** One line of plain words, 16 px apart, `--t-caption`; sticky at the top of the scroll on the page ground, 8 px above and below; scrolls sideways on a narrow window instead of wrapping. Sections keep 44 px of scroll margin so the nav never covers a heading.
- **Colour.** Links `--text-2`, the current one and a hovered one `--text`, counts bare numbers in `--text-3`. No pills.
- **Motion.** The underline slides to the section in view (250 ms, the shared curve); first paint and resizes snap. Reduced motion: it jumps.
- **Library.** transitions.dev "Tabs sliding" (`.t-tabs`, `.t-tab`, `.t-tabs-pill` in `kit/transitions/transitions.css`), measured as `ui/Tabs.tsx` does; an IntersectionObserver on `.scroll` picks the section.
- **Kept.** A link scrolls to its section and moves the focus there; the scheduled count.

## 7. Story history

- **Job.** See what each earlier story came to, and open one to its card.
- **Seen first.** The day heading and its tally ("2 posted, 1 nothing posted"), then the rows.
- **Space.** The Log's timeline: day groups, 40 px rows, the mark on the line; a row is the title (`--t-ui`), the project (`--t-meta`), the views (tabular, right) and the time. The posted-only view keeps its list, with the 72 by 48 thumbnail now at the row's end.
- **Colour.** Tick = posted (grey, no word), square = it can still go out, ring = nothing posted. The standing ("Rejected by you", "Held") is a word before the title in `--text-2`; amber when it needs him. No chips.
- **Motion.** The timeline's: rows open in place on its spring; reduced motion jumps.
- **Library.** `kit/arc/Timeline.tsx` (Arc timeline, MIT), built exactly as `x/posts/Log.tsx` builds its events; the opened body is the existing `StoryCard`, built only when opened.
- **Kept.** The Posts / Earlier stories switch, the 30-day sentence, every action of the story card, the empty sentences.

## 8. "Make today's ship log"

- **Job.** Draft today's ship log now instead of waiting for the evening.
- **Seen first.** A secondary button at the right end of the Story history head.
- **States.** "Make today's ship log" → "Reading today's commits" → "Story below"; an error goes to the red toast as before and the button returns.
- **Library.** `kit/arc/ActionButton` (Arc action-button, MIT).
- **Kept.** The toast on success and on failure, the "From your own work" list under the history (its rows now `--t-caption`).

## 9. Old drafts

- **Job.** Post, schedule, hold or discard a draft from before the three tabs, or let it go.
- **Seen first.** One closed accordion row: "N stories, M expired" with the draft count as its figure.
- **Space.** Open, the drafts sit two across at most (`minmax(max(24rem, 50% - 24px), 1fr)`), 24 px apart; each grid item is `minmax(0, 1fr)`, which ends the overlap (`.sg-item` got the same fix for the pages that still use it).
- **Colour.** The reply card of Today: record line (source, when; "expired" in amber at the far end), the story quoted behind a rule, the words in serif, the last row with where it stands (amber when autopilot stopped it) and the decision. One ink button: Post when posting is allowed, else Schedule.
- **States.** Versions are the card's variant buttons ("Version 1", "Version 2"); editing is in place and an edit holds the draft on leaving the field, as before; sending dims the card, success folds it into a receipt line.
- **Motion.** The accordion's spring; the card's middle glides to its new height. Reduced motion: both land at once.
- **Library.** `kit/arc/Accordion.tsx` (Arc accordion, MIT), `kit/affect/DraftCard.tsx` (affectUI Email Draft, MIT), used as in `today/ReadyReply.tsx`.
- **Kept.** Discard, Hold/Release, Open in X, Schedule (anyway), Post, the story link, the media suggestion, the picture picker, the made-from source and "How this was made" (under the last row). Ctrl+Enter presses the ink button and E edits with the card focused.

## Status of this tab (stopped early on the owner's word)

- **Done and committed:** 1 Scheduled list, 2 Log rows (and the steps inside a row), 3 Views chart, 4 Tables.
- **Entry 4 was not polished after its first screenshot:** the breakdown's small headings come out too heavy (they should be `--t-ui` 500), and the note under "Follows gained" needs a check.
- **Not started:** 5 Stat figures (Arc metric-card, animated-counter, sparkline: nothing is in `kit/` yet); 6 the jump nav, Story history, Old drafts (its two-column grid overlaps: `.sg-item` needs `grid-template-columns: minmax(0, 1fr)`), the ship-log button.
- **For the merge:** x.css no longer has the old `.step` rules. They also matched Job Manager's run log (`li.step`), so that list changes once this lands.

<!-- posts: entries go under this heading -->

---

# X Manager › Setup

## 1. Limits form

- **Job.** Set each limit Auto works inside, and see beside it what asterick.toml allows. A limit may be tighter than the file's, never looser.
- **Seen first.** The values: a column of numbers in 500 weight, each in its field. Then the name at the left, then the file's ceiling at the right. Before, the ceiling was hidden until the pointer was on a row; now it is always printed, once per row, under one heading.
- **Space.** A table of settings, 46 rem wide. Three columns under one 32 px heading row ("Limit", "Now", "asterick.toml allows"): the name (the rest of the width), the control (172 px), the ceiling (11.5 rem, right-aligned, tabular). Five groups 24 px apart, each with a 14 px title and one quiet sentence on the same line; rows 44 px, ruled. The unit stands inside the field after the number ("20 min", "1,000 views", "8.5 of 10"), so the unit column is gone and so are the unit words in the ceiling. Save and Reset are in a foot that stays at the bottom of the scroll. Under 900 px the ceiling goes under the name.
- **Colour.** Ink only at rest. Names in `--text-2` (7.2:1), full ink on the row in use; values `--text` 500; units and ceilings `--text-3` (4.8:1 on the page, 4.7:1 inside a field). A value that leans on its ceiling lights the ceiling's own words in amber (5.0:1) for a second and a half; a refused value has a red shell and its reason in red (6.3:1) where the ceiling was. Ticks for the reply kinds are ink, not green: a tick in a form is a choice, and green is kept for what runs. Save is the one filled button.
- **States.** Changed: the name goes to full ink, "was 8" stands before the field, the button counts ("Save 2 changes"). At a ceiling: the step button on that side is dimmed; a press there makes the value strain a few pixels and spring back, and a typed value past it is tinted amber and returns to the ceiling when the field is left. A time that is plainly wrong, or a 422 from the server: nothing is stored, every value he typed stays, the field named in the server's sentence gets the red shell and one shake, its reason replaces the ceiling in the same cell (`role="alert"`), and the keyboard is put in that field. It stays until he changes that field. A failure that names no limit (a 500, a server without the route) is one red sentence beside Save. Saving: the button says "Saving" with a spinner, then "Saved" with a drawn tick for 2.4 s. A server that only reports limits: plain values, no fields, the heading says "In asterick.toml". A limit only the file holds (the posts window): a plain value and "asterick.toml only". Loading: six lines of 44 px. Could not load: one sentence and Try again.
- **Motion.** Digits roll like an odometer, by place value; a held step button repeats and speeds up; the strain at a limit is a spring with no bounce. The refused field shakes once (four legs, 280 ms). "was 8" arrives with the text swap; the reason arrives with a 260 ms settle. A tick draws itself in 350 ms after its box fills. All of it stops under `prefers-reduced-motion`; a met limit then answers with the amber tint alone.
- **Library.** `kit/arc/NumberField.tsx` (Arc Number Field, MIT). `kit/affect/FormField.tsx` (affectUI Form Field, MIT) in a new one-line layout: it ties name, control and message together and swaps the reason in where the ceiling was. `kit/arc/Checkbox.tsx` (Arc Checkbox, MIT, Radix taken out) with the tick drawn by transitions.dev "Checkbox check". transitions.dev "Error state shake" for the refused field and for the sentence beside Save. `kit/arc/ActionButton.tsx` for Save.
- **Kept.** Every limit of `LIMIT_FIELDS` with its group, label, unit, bound and hint; the body of `PUT /api/autopilot/limits` (only what changed, nested by path); Reset; the count on Save; the reason kinds are barred (as the box's title, and now also in words in the ceiling cell); both channels' modes with the link to Today, a pause with Resume, a fall back to Draft, the dry-run sentence. Arrow keys, Shift or PageUp and PageDown for ten steps, Home and End, Escape to undo a typed value, Enter to save.
- **Changed place.** The ceiling moved from a hover note to its own column. The unit moved from beside the field into it. A number past its ceiling can no longer be typed and left standing with a disabled Save: the field holds it at the ceiling and says so. The two sentences about the channels became one. A failed Resume is said under the line, in red, not in a toast. "Limits saved" is said by the button, not by a toast.

## 2. Accounts and searches

- **Job.** Say who is read, and under whose posts Auto may reply by itself. Add, pin, pause and remove.
- **Seen first.** The column of Auto switches at the right edge: which are filled and which are rings. Then the handles. Before, each of 24 rows had a pin mark, a line of facts in a sentence, a switch and two icon buttons; now a row is a handle, three right-aligned numbers and a switch, and the word "Auto" stands once, as the column's heading.
- **Space.** Four parts, 24 px apart: reading, watched accounts, searches, never reply to (and suggested accounts when there are any). Reading is one 32 px line (the switch with its label, how often, the link to X's scheduled list at the right) and under it four facts, each a 12 px name over a 14 px value, 24 px apart, with no box. A part's head is one 32 px line: title, count, and at the right the field with Add, so adding does not sit under 24 rows. Tables follow DataTable: a 32 px heading row in metadata type, 40 px ruled rows, numbers right-aligned and tabular. Pinned accounts are a group with one heading row ("Pinned: read first"), the rest a second ("Read in turn"), in place of a pin mark on 13 rows.
- **Colour.** The only green is a switch that is on. Off is an outlined track with a grey thumb (the ring that means "off"), so on and off differ by shape too and both edges clear 3:1 (`--text-3`, 4.8:1 on the page). Handles `--text`, numbers `--text-2` (7.2:1), headings and fact names `--text-3`. Amber: the pause with Resume, a count of walls, a search that X slowed, a low-reach ratio past 40%. Red: an account that could not be read, a refused add.
- **States.** Reading paused: an amber line with Resume under the switch; walls in the last day under "Reads today" in amber. Row under the pointer or holding the focus: the hover tint, and Pin or Unpin and Remove appear before the switch (always shown on touch). A paused search: its query in tertiary ink, a diamond and "Paused"; slowed: "Slowed to 40 min" in amber; its last error after the query. Not read: a fold with its own table (account, why, followers). Suggested accounts: the first five, then "Show all 141" (they all stood open before). Never reply to: handles as tags in one field; a handle from asterick.toml has no remove button and says so in its title. A failed add or change: one red sentence under the part's head, and the field's border in red. No account yet: one sentence. Loading: eight 36 px lines. A server without the Auto flag: no Auto column, and the sentence says why.
- **Motion.** The switch's thumb widens toward the other side while it is held, then travels on a spring with no bounce while the track's fill crossfades. A tag blurs in where it was typed and the field's height follows its rows on a spring; Backspace first picks the last tag with a ring that glides, then removes it. Row actions fade in 120 ms. Reduced motion: every one lands in a step.
- **Library.** `kit/arc/Switch.tsx` (Arc Switch, MIT, Radix taken out), now the engine of `ui/Switch`, so Projects, Job Manager, rules and voice sources use it too. `kit/arc/TagInput.tsx` (Arc Tag Input, MIT) for never reply to. The tables are plain markup in DataTable's conventions (`ui/DataTable` is being rebuilt by the Posts pass).
- **Kept.** The reading switch, its cadence and window, Resume; all five facts with their tooltips (reads and limit with the account and search counts, fresh posts an hour by source, replies under 5 views, the home timeline, X's scheduled list); Auto per account and per search with its two titles; pin, unpin, remove; pause, resume, remove for a search; "last read" and "your best reply" as titles; the xAI line and the three search errors; add by handle or profile link, add a search, add from suggestions; never reply to with add and remove.
- **Changed place.** Add account and Add search moved from under their lists to the part's head. The pin mark per row became a group heading. "N followers · N replies from you, usually N views" became three columns. Walls in the last day moved under "Reads today". The two paragraphs about searches became one. The never-reply list became tags in its own field, and its Add button is the Enter key.

## 3. Voice and rules

- **Job.** Show what the writers are told about how he writes, let him change a rule's words or turn it off, and say which of his own lines they learn from.
- **Seen first.** The portrait: one paragraph about how he writes, in the reading face, because it was written for him. Then the rules, each a line of words with its switch at the right edge under one "On" heading per group.
- **Space.** Five parts, 24 px apart: the sync line, how you write, how you talk, rules, voice sources. The sync line is one ruled row: a shape, the first sentence of what the last run did, its age, and Sync now at the right; the rest of the sentence is behind a fold. How you talk is a table (lines, median length and five shares, right-aligned) with the favourite words on a second line per tone. A rule is its words and one line of facts (where it came from, how often it was backed, what it does to a draft, the decision behind it), cut to one line with the whole of it as the title. Add a rule sits in the rules' head. Voice sources are a table (lines, in use, last read, Use); a source's name opens what is behind it: how it is imported, whose name its files carry, and a sample.
- **Colour.** Ink. The portrait is `--text` serif 16/26; rule words `--text`, their facts `--text-3` (4.8:1); a rule that is off is tertiary ink with a ring for a switch, not struck through. Green only on switches that are on. Red: a failed save or load, the second step of a delete.
- **States.** Editing a rule: its words become a field in place with the same metrics; Enter saves, Shift+Enter adds a line, Escape takes the old words back; the new words stand quieter until the server has them, then a tick draws; a refused save puts the last saved words back, says so, and offers Try again with what he typed. An empty rule is refused in place. Delete asks once more ("Delete?", "Delete all 44.3K lines?") and goes back when it loses the focus. Noticed rules have Keep and Dismiss in place of a switch. Sync running: the step and a clock, the button busy; failed: a cross and "Try again". Loading: lines of the rows' height. A tone summary in a shape this page does not know is shown as its sentence.
- **Motion.** The edit frame follows the typing on a spring; saved text and a rolled-back text move in opposite directions; a source opens on the grid-row fold in 250 ms with its chevron turning. Reduced motion lands each in one step.
- **Library.** `kit/arc/InlineEdit.tsx` (Arc Inline Edit, MIT) for a rule's words and for the name a source's files carry. `kit/arc/TagInput.tsx` for Never mention (it is shown in Settings). `ui/Switch` on Arc's switch; `ui/Fold` for what is behind a source.
- **Kept.** Sync now with the last run's sentence and age; the profile and its counts; every tone's figures; every rule with its origin, evidence, mode, scope and reason; edit, on or off, delete; Keep and Dismiss; Add a rule to Style or Lesson; the turned-off rules behind their fold; per source its switch, lines, lines in use with the reason as a title, last read, delete all, the import instructions, the name, the last note, sample lines with delete; Upload an export, Read the folder now and what the read found; Never mention with add and remove.
- **Changed place.** Add a rule moved from under the rules to their head. "Because you turned down …" moved from a third line into the line of facts. The file picker is a button. `window.confirm` for deleting a source became the same two-step button the rules use. The name fields save on Enter or on leaving, without a Save button. Never mention's Add button is the Enter key.
- **Not checked by eye yet.** The words line under each tone, the rule being edited, the open source in light, and Never mention in Settings were built after the last screenshot that was looked at.

<!-- setup: more entries go above this line -->

## 4. Projects

- **Job.** Say which repos may be posted about, and see which were worked on lately.
- **Seen first.** The "May post" switches down the right edge.
- **Space.** The accounts table's conventions: 32 px heading row (`--t-meta` `--text-3`), 40 px ruled rows. Columns: Project (name 500; the GitHub repo after it when it differs, then anything unusual: status, private, what its posts did), Last work (relative, right), May post (the switch, one heading). Paused repos behind "N paused repos", as rows of the same table.
- **Colour.** Ink; the repo and facts `--text-3`; an inactive project's name `--text-2`. Switch on is green.
- **States.** Empty: one sentence and "Sync GitHub now". A failed change: one red line.
- **Motion.** The fold's height (250 ms); the switch thumb on its spring. Reduced motion: none.
- **Library.** `ui/Switch` (Arc switch), `ui/Fold`, `kit/arc/ActionButton` for "Sync GitHub now" ("Syncing", "Synced") at the right of the section head.
- **Kept.** The project link, the order (may post, then latest push), the toast after a sync.

## 5. The frame: the section rail

- **Job.** Move between Automation, Accounts, Voice and Projects.
- **Seen first.** The current section: ink, 500, on the hover-tone fill.
- **Space.** 13 rem rail, sticky, 32 px rows in `--t-ui`. Under 900 px the rail gives way to a segmented control across the top (short labels: Automation, Accounts, Voice, Projects).
- **Colour.** Rest `--text-2`, hovered and current `--text`; the fill is `--hover`.
- **Motion.** One fill glides to the chosen section on Arc's morph spring, as in Settings. Reduced motion: it jumps.
- **Library.** `kit/arc/Selection.tsx` (Arc's gliding highlight), used exactly as `screens/Settings.tsx`; `ui/SegmentedControl` (Arc) when narrow.
- **Kept.** The tablist, its arrow keys, the `#hash` links and their old aliases. Voice and rules looked at in light: nothing to fix.

---

# Shell

## 1. Sidebar

- **Job.** Go anywhere in one press, see at a glance what waits for him and what is running, and give the width back when he wants the page.
- **Seen first.** The row he is on (the only filled row), then an amber count if something needs him. Everything else is ink at two strengths.
- **Space.** 248 px open, 56 px closed. Rows are 32 px on a 12 px inset, icons in one column at 20 px, words at 46 px; the collapse control, the counts and the theme button share the right edge. Groups are 12 px apart with a 28 px label. The footer reads bottom-up: Settings and theme, the services line, what is running. Before, closing the sidebar removed it and left one floating button; now closed is a rail of the same icons in the same places, so the page gains 192 px and nothing has to be found again.
- **Colour.** Ground `--surface-2`, no line. Labels `--text-2` (6.9:1 light, 8.0:1 dark), group names and idle icons `--text-3` (4.7:1, 5.2:1), the current row `--text` on a `--hover` wash. A plain count is a number in `--text-3`. A count of things that need him is the one filled mark: it was amber on its own tint (4.0:1 in light, under AA) and is now the page ground on amber (5.0:1, 8.1:1). A service that is down is a red cross and a red sentence; all up is one quiet line with a green tick. The spinner of "working on" is green, the only motion that loops here.
- **States.** Open; rail (wide screens: icons only, each with its name as a tooltip to the right, a count shown as a dot on the icon, amber if it needs him, the number in the tooltip and the accessible name; group names become a short rule; recents are hidden); overlay under 1024 px (as before, with the scrim and the floating open button). A recent chat shows its bin on hover or focus, and the bin asks "Delete?" before it deletes. Working on: absent when idle; one title or "Working on 2"; it opens a panel with each task, its progress line and Cancel. The rail choice is remembered on this computer.
- **Motion.** The highlight of the current row glides to the next one (one shared layout element, Arc's morph spring, 0.42 s, no bounce). Open to rail: the width moves in 300 ms while each label, count and key hint shrinks, fades and blurs out of its slot, so icons stay where they are; the theme button rides the edge in and rises over Settings in the same 300 ms. The sun turns into the moon (0.6 s spring, the rays draw back one after the other). A count pops in when it appears and its number changes with the text swap. The panel grows out of its line (0.3 s spring, rows a beat later) and leaves in 120 ms. All of it is off under `prefers-reduced-motion`.
- **Library.** `kit/board/SidebarRail.tsx`: BoardUI's dashboard sidebar under its app shell (MIT), its `Collapsible` slot and row with their class strings; the selected row is the gliding highlight of Arc's Tabs (MIT). `kit/kobra/ThemeIcon.tsx`: Kobra's morphing theme icon (free tier, personal use). `kit/arc/Popover.tsx`: the panel of Arc's User Menu (MIT). `kit/transitions/transitions.css`: transitions.dev "Notification badge", for the dot in the rail and the count's pop.
- **Kept.** New chat, Search (Ctrl K), Skills, Projects, X Manager with its review count, Job Manager with "need you" before "to decide", every recent chat with its two-step delete, the working-on list with links and Cancel, the services line with its tooltip (each service, the GPU temperature and the speed) and its link to System, Settings, the theme toggle, the collapse control, closing the overlay after a pick on a narrow screen.
- **Changed place.** Closed on a wide screen is the rail, not an empty edge: the open control is at the top of the rail instead of floating over the page. The working-on list opens as a panel over the sidebar instead of pushing the footer up. In the rail, recents are reached by opening the sidebar or from Ctrl K.

## 2. Command palette (Ctrl K)

- **Job.** From anywhere: go to a screen, run one of five actions, open a chat, or ask a question in a new chat, without the pointer.
- **Seen first.** The field. Under it the row Enter will act on, which is the only filled row; the footer says in words what Enter will do with it ("Go there", "Stop everything", "Ask in a new chat").
- **Space.** 608 px wide, 14 vh from the top. Field row 52 px, results in 36 px rows under 12 px group names, at most 380 px before the list scrolls inside itself, footer 36 px. Icon column, words and key hints share three edges all the way down. Before, a query put "Ask in a new chat" first, so typing "set" and Enter asked a model about "set"; now what matches comes first and the question is the last row, and the only row when nothing matches.
- **Colour.** Ground `--bg` with the dialog shadow, no outline. Rows `--text-2` (7.2:1, 7.9:1); the active row `--text` on `--hover`; group names and the footer `--text-3` (4.8:1). The letters that matched are full ink at weight 600: a match is shown by weight, not by a hue. Key hints are tinted chips in mono. The one colour: the amber mark on "Needs you".
- **States.** Empty query: Needs you (only when there is something), Go to (12 screens), Actions (5), Recent chats. Typing: ranked results with groups in the order of their best match. Nothing matches: one sentence, set left ("Nothing here is called …"), and the question row, already active. Loading: while the chats are fetched, three rows in the shape of results under "Recent chats". Esc clears the query first, then closes; the Esc chip is also the pointer's way out; a press on the scrim closes.
- **Motion.** Opens rising 6 px from 0.98 on Arc's smooth spring (0.4 s, no bounce) and leaves in 120 ms with the scrim. One highlight follows the active row on the snappy spring, for the pointer and the arrows alike. Rows that stop matching fade while the others glide into place, and the frame follows the list's height on a spring, so a keystroke is one movement. The clear button pops in with the first letter. Reduced motion: everything lands at once.
- **Library.** `kit/arc/CommandPalette.tsx`: Arc's Command Palette (MIT), its search, ranking, highlight, height frame and row motion as published. `kit/affect/Kbd.tsx`: affectUI's Kbd (MIT) for every key hint. The native `<dialog>` brings the focus trap and the top layer. `cmdk` is no longer imported (it is still in `package.json`, which this pass does not edit). Kobra's command menu was read and not taken: the downloaded item is built on its own menu engine and its stylesheet is not part of the free files.
- **Kept.** Ctrl K and Cmd K open and close it, the sidebar's Search row opens it; every command: the "N waiting in the Job Manager" row, the 12 screens with G X and G J shown, X Manager: stop everything, Sync rules and voice now, Refresh from X, the theme switch, Keyboard shortcuts (?), every recent chat, and "Ask in a new chat" with the words typed.
- **Changed place.** "Ask in a new chat" moved from the first row to the last. Ctrl Enter asks from anywhere in the list, and the footer says so whenever there is a query.

## 3. Toasts

- **Job.** Say in one sentence what just happened, offer the one way back (Undo) while there is time, and keep an error on screen until he has seen it.
- **Seen first.** The sentence of the newest toast. An error adds a red mark before it; Undo is the only outlined button.
- **Space.** Bottom centre of the page area, at most 480 px wide, 24 px from the edge. One row of 40 px: sentence, action, dismiss. Reasons, when a toast offers them, are a second row of plain words. Before, a new toast replaced the one on screen, so an error could be wiped by "Saved." a second later; now older toasts tuck behind the newest, 14 px higher and 5% smaller each, three deep, and the stack fans out into a list under the pointer or the keyboard.
- **Colour.** The raised face (`--pill-face`) with the popover shadow, no outline, so it is seen over a card as well as over the page; tucked toasts fall back to `--surface`. Sentence `--text` (17:1 light, 12:1 dark), reasons and dismiss `--text-2`. Red only on the error mark. The time left is a 1 px line in `--text-3` that drains.
- **States.** Timed (5 s unless the caller says otherwise): leaves by itself, its dismiss button waits for hover or focus. Error: stays until dismissed. With an action: the action runs and the toast goes. With choices: each runs and the toast goes. Held: the clock stops while the stack is open, while a toast is dragged and while the tab is hidden, except for a toast whose caller owns the clock (the undo windows), which keeps counting. The same sentence again restarts the one in front instead of stacking a copy. Swipe right throws one away, Esc on a toast dismisses it, Alt T moves the focus into the stack.
- **Motion.** Arrives from 16 px below at 0.97 with a 2 px blur in 350 ms and leaves the same way in 250 ms (transitions.dev). Tucking, fanning out and height changes ride Arc's springs (no bounce), retargeted mid-flight so quick toasts never queue. A thrown toast keeps its velocity. Reduced motion: a fade in place.
- **Library.** `kit/arc/ToastStack.tsx`: Arc's Toast Stack (MIT), its queue, stack geometry, swipe, pause and focus hand-off. The arrival and departure are transitions.dev's "Toast". Kobra's toast and affectUI's notification stack were read and not taken: Arc's covers both.
- **Kept.** `useToast().show({ message, tone, action, choices, duration, pauseOnHover })` returning an id, `dismiss(id)`, `ToastProvider`, `ToastViewport`, the types; all 23 callers untouched. Undo with Ctrl Z, the reason choices and the draining line of the undo window work as before.
- **Changed place.** Nothing moved. New: more than one toast can be on screen, and every toast can be dismissed.

## 4. Empty and loading states

- **Job.** Loading: hold the place of what is coming, in its shape, so nothing jumps when it arrives. Empty: say in one sentence that there is nothing and, if there is one, the thing to do about it.
- **Seen first.** Loading: the page title and its sentence, which are already there; the placeholders are the quietest thing on the page. Empty: the sentence, set left where the first row would be.
- **Space.** A placeholder list is rows of the height the caller gives (56 px by default) 12 px apart, radius 10; a single placeholder is a line of the height given, radius 4. The sidebar's recents now load as three lines on the 32 px row grid. Empty is at most 34 rem wide: a bold 14 px sentence, an optional second sentence in `--text-2`, an optional button 8 px under. No icon, no box, not centred.
- **Colour.** Placeholders are ink at 7% (they are not text and carry no information; the busy state is announced with `aria-busy` and a label). Empty: `--text` for the sentence (16.7:1), `--text-2` for the second (7.2:1).
- **States.** Loading; loaded; empty; empty whose sentence changes in place (a filter); an error is the caller's red sentence with "Try again", as before.
- **Motion.** The pulse was endless; it is now Arc's: 1.8 s, each row 90 ms after the one above, eleven times (about 20 s), then it rests, so a page that never answers stops moving. Hand-over: a list given its content (`<SkeletonList loading={…}>{content}</SkeletonList>`) cross-fades in place, the rows blurring out 2 px while the content sharpens in, 400 ms, and the rows then leave the layout. An empty state arrives with the content half of the same recipe, so a skeleton that turns out to stand for nothing also hands over softly. A changed sentence swaps with the text swap. Reduced motion: no pulse, no fade.
- **Library.** Arc's Skeleton (MIT): the pulse and its timing, as rules of `.skeleton` in `ui.css`. transitions.dev "Skeleton loader reveal" in `kit/transitions/transitions.css`, driven by `ui/Skeleton.tsx`. Arc's Empty State (MIT): only its in-place swap of the copy, done with `kit/transitions/TextSwap`; its centred layout and icon are the opposite of our rule and are not taken, and the same goes for affectUI's. transitions.dev "Shimmer text" is not taken: it loops, and only the running dot and the thinking beam may.
- **Kept.** `Skeleton({ width, height, className })`, `SkeletonList({ rows, height })` and `EmptyState({ icon, title, children, action })` as their 27 callers use them. `SkeletonList` gains two optional props, `loading` and `children`, for the hand-over; pages that still switch between the list and their content get the new pulse and the soft arrival of an empty state, and can adopt the cross-fade by wrapping.

## 5. Workspace header and route tabs

- **Job.** Name the workspace, hold its one control, and move between its pages.
- **Seen first.** The serif title; then the tab he is on, which is the only one in full ink and the only one underlined.
- **Space.** Title row 32 px with the action at the right edge, tabs 12 px under it in a 36 px row, 24 px between labels, on one hairline across the page. Unchanged in size; `WorkspaceHeader` keeps `title`, `tabs`, `action`.
- **Colour.** Idle tabs were `--text-3`; they are links he must read, so they are `--text-2` (7.2:1, 7.9:1). The tab in force is `--text` with a 1 px ink underline lying on the hairline. A count is a plain number.
- **States.** Idle, hover (full ink), current, keyboard focus (the 2 px ring inside the row), a count that appears. More tabs than room: the row scrolls sideways.
- **Motion.** The underline is one element that slides from the tab he leaves to the tab he lands on and changes width on the way, 250 ms on our curve. It is placed without motion on first paint and when a count or the window changes a width. Labels never change weight, so nothing else moves. Off under reduced motion.
- **Library.** transitions.dev "Tabs sliding" (CSS in `kit/transitions/transitions.css`, its measuring script in `ui/Tabs.tsx`), as an underline instead of a pill.
- **Kept.** Every tab is a real link (middle-click, Tab, Enter), `end` matching, the counts and their labels, `aria-label` of the row.

## 6. Tooltip

- **Job.** Name an icon, or give the fact behind a mark, on hover or keyboard focus. It never holds anything he must click.
- **Motion.** transitions.dev "Tooltip": an 80 ms wait (it was 300), in over 150 ms from 0.98, out in 50 ms. Arc's skip window: for 300 ms after one tooltip the next does not wait, so a row of icons (the rail) reads one after the other. It grows from the edge nearest its control. Off under reduced motion.
- **Colour.** Page ground on ink (16.7:1, 15.3:1), 12 px medium.
- **Library.** `kit/transitions/transitions.css` (the recipe), `kit/arc/tooltip-warmth.ts` (Arc Tooltip, MIT, the skip window only).
- **Kept.** `Tooltip({ label, children })`, the flip below near the top edge, Esc and pointer-down close it, `aria-describedby`. Two optional props were added: `side="right"` and `disabled`. Inside an open dialog the bubble is rendered in the dialog, so it is no longer hidden under the top layer.

## 7. Dialog and sheet

- **Job.** Hold a short task on top of the page (an approval, a hand-off form, a zoomed screenshot, the shortcut list).
- **Motion.** Dialog: opens from scale 0.96 and opacity 0 in 250 ms, closes to the same in 150 ms, the shared curve; the scrim fades with it. Sheet: slides its own width in 250 ms and out in 150 ms. Esc, the scrim and Close all play the exit: the native `<dialog>` stays open for the 150 ms of `.is-closing`, then closes, and the focus goes back to what opened it. Reduced motion: no transition, the close is immediate.
- **Library.** transitions.dev "Modal" (`.t-modal`, `.is-open`, `.is-closing` in `kit/transitions/transitions.css`), driven from `ui/Modal.tsx`; the old `@starting-style` and `translate` rules of `.dialog` and `.sheet` are gone.
- **Kept.** Props of `Modal`, `Dialog` and `Sheet`; focus trap; `data-autofocus`; the click on the scrim closes.

## 8. Shortcut sheet

- **Job.** List every key the app answers to.
- **Space.** Group titles in `--t-ui` 500 sans (no mono, no uppercase), 24 px between groups; rows 32 px with no rules; labels on one left edge, keys in a right-aligned column.
- **Colour.** Titles `--text`, labels `--text-2`, keys drawn by `Kbd`.
- **Library.** `kit/affect/Kbd.tsx` (affectUI kbd, MIT), inside the `Sheet`.
- **Kept.** Every row it had, plus the keys the shell gained: Ctrl Enter in search (ask in a new chat), Alt T (to the notifications), and the old-draft card's Ctrl Enter and E.

## Shell: where this pass stopped

- **Done (7 commits):** sidebar and rail, command palette, toast stack, empty and loading states, route tabs, tooltip.
- **Left:** dialog and sheet on transitions.dev "Modal" (`ui/Dialog.tsx`, `Modal.tsx`, `Sheet.tsx`: today they use our older 250 ms slide, and they close without an exit); the shortcut sheet (`shell/ShortcutSheet.tsx`: move its keys to `kit/affect/Kbd`, drop the mono group headings, and list the two new keys, Ctrl Enter in the palette and Alt T for the toast stack).
- **Not screenshot-checked:** the tooltip's new timings (built and type-checked only). Pages have not adopted `<SkeletonList loading>{content}</SkeletonList>`; that is one line per page for the other tabs.
- **Unused now:** `cmdk` is still in `package.json` but no longer imported.


---

# Chat

## 1. Tool calls

- **Job.** Between the words of a reply: say what the model looked up, how long it took and whether it worked, without taking the reply's place. The detail is there when an answer looks wrong.
- **Seen first.** The reply's prose. A call is one 28 px line in the caption size: the tool's icon, what it did ("Searched the web"), what about (the query, the story) and, only when there is something to say, its state. Several calls in a row are one line: "Searched the web 4 times", or "Used 5 tools" when they differ, with the icons of the tools used.
- **Space.** The line hugs its words and is not stretched over the column, so the eye does not travel to a far edge for a chevron. Opened, a call's detail starts under its name (22 px in): the arguments, the sources as links with the site at the right edge, then the result. A group's calls hang from a hairline under the group's first icon. Before, a call with sources showed the links instead of the result and never its arguments; now all three are there, and a long result stops at 220 px (132 px under a list of sources) with "Show all".
- **Colour.** Ink only. The name is `--text-2` (7.2:1), the summary, the time and the labels `--text-3` (4.8:1), a source's title `--text`. Code sits on `--surface-2`, one step of tone and no frame, in `--text-2`; JSON keys are `--text`, so the highlight is weight of ink and no hue. Red is used for one thing: a cross with "Failed" or "No result", the count "1 failed" on a folded group, and the error sentence.
- **States.** Running: the green running dot and whole seconds; a folded group shows the call in flight and the time of the whole stretch. Done while the page watched: a drawn tick and the duration ("2.3s"), kept after the log reloads; a call read from the stored log has no time and prints no state. Failed: the cross, "Failed", and the call opens by itself with the error as one red sentence above its arguments (when it fails live it shuts again if the call is run again, unless he toggled it). No stored result (the reply was stopped or cut off): the cross and "No result", shut, with the sentence inside. Hover: the `--hover` wash and full ink. Focus: the 2 px ring on the line, the copy buttons, "Show all" and a block that scrolls.
- **Motion.** The detail grows on `grid-template-rows` in 250 ms with its content fading in; the chevron turns half a circle. A change of state arrives from 3 px below with a 2 px blur; the tick draws once. The group's label changes with the text swap when the next tool starts. Copy: the sheets blur out and a tick draws in for 1.4 s. Nothing loops but the running dot. Reduced motion lands everything in one step.
- **Library.** `kit/affect/ToolCall.tsx` and `tool-call.css`: affectUI's Tool Call Card and ToolCallGroup, the clean variant (MIT). Its card, tiles, shadows, blue and the shine over "Using tools…" are not taken; its mechanics are.
- **Kept.** One line per call with its icon and words, the first argument as the hint, the count of sources, the links to the sources (new tab), the raw result, the live timer, opening and closing by click, Enter or Space.
- **Changed place.** The spinner and the failure mark were in the icon's place at the left; the state now follows the words (dot, tick or cross, then the time or the word) and the tool's icon stays put. Calls made one after another are folded into one line; each is one click away. The chevron points down and turns up, as in the library, where it pointed right and turned down.

## 2. The thread: questions, replies, what can be done with them

- **Job.** Read a conversation that may be days old or still being written: who said what, when, and get back a reply's words.
- **Seen first.** The reply's serif prose at a reading measure. His own words are a quiet bubble on his side; nothing else has a fill. The only controls on show are under the newest reply.
- **Space.** One column of 45 rem. A question and its reply are 24 px apart; a reply's parts 12 px; the next question starts 48 px under the last line of the reply, and the reply's line of actions lives inside that gap, so showing it moves nothing. Two questions in a row close up to 6 px and share a tighter corner. Paragraphs, lists and headings stop at 39 rem (about 80 characters); tables and code may use the whole column. A new day is its name between two hairlines ("Friday", "Yesterday"), level between what ended and what begins. Before, every gap was 24 px plus an invisible row, a rule was a full-ink line and a table was a grid of boxes.
- **Colour.** Ink only. The bubble is `--surface` with `--text` (15.7:1 light, 14.2:1 dark). The times, the day names and the resting icons are `--text-3` (4.8:1); a hovered icon and the tick after Copy are `--text`. A table has no box: rows on hairlines, the heading row in `--text-2` 500. A rule is a hairline. Code is on `--surface-2` and told apart by ink: names keep the full ink, strings, numbers and keywords step back, comments step back twice and lean. Red is for a reply that failed, as one sentence.
- **States.** Loading: lines in the shape of a short exchange. Could not load: one red sentence with "Try again". Arriving: each word resolves in; the log is marked busy, so a screen reader reads the reply once it is whole. Failed while arriving: what came stays, then the red sentence with "Try again", which sends the question again. Scrolled away from the end: a pill, "Jump to latest", or "New reply" when something landed out of view. Hover or focus on a message: its time and its actions; on touch they are always shown. After Copy: the icon is a tick and the tip says "Copied" for 1.6 s.
- **Motion.** A message just sent, and the reply that follows, come in from 8 px with a 4 px blur in 320 ms; messages read from the log are simply there. Arriving words fade through a 1 px blur in 350 ms, 60 ms apart, in order; when the model writes faster the gap closes instead of the words falling behind. While a reply arrives and he is at the end, the thread stays pinned: the scroll jumps before paint and the content springs up from where it was. The pill rises on a spring and its two labels crossfade. Reduced motion lands all of it in one step.
- **Library.** `kit/arc/ChatThread.tsx`: the scrolling half of Arc's Chat Thread (MIT): pinning, the pill, the day names. `kit/kobra/Conversation.tsx`: Kobra's free Conversation (personal use): the bubble on the sender's side with its tail corner, the bare variant for the reply, the arrival. `kit/affect/MessageActions.tsx`: affectUI's Message Actions (MIT): the quiet bar, Copy with its tick and tip, the arrow that turns once. `kit/affect/CodeBlock.tsx`: affectUI's Code Block (MIT) with its colorizer. `kit/transitions/StreamingText.tsx`: transitions.dev "Streaming text", as a rehype step so it works on markdown that is still arriving.
- **Kept.** Copy a reply; the speed and the time a reply took, under the newest reply; staying at the end while a reply arrives and not being pulled back after scrolling up; the reply's error; markdown with tables.
- **Changed place.** Copy and the speed line were two rows; they are one line under the reply, with the time it was said. New: Copy and the time for his own messages (beside the bubble, on hover or focus), "Ask again" under the newest reply and "Try again" after a failure (both send the same question again, as he did by hand), a copy button on every code block, the day names, the pill. Not taken from the libraries: thumbs, versions and read aloud (the server keeps none of them), reactions, avatars, typing dots.

## 3. Waiting for the first word

- **Job.** Between sending and the first word, and between two tool steps: say what the reply is waiting for, truthfully.
- **Seen first.** One line where the reply will start: the thinking beam, the reason, and a count in quieter ink.
- **Space.** 28 px, the height of a tool line, so a call that starts next takes its place without a jump. The beam is 14 px wide, the width of a tool's icon, and the words start on the same edge as a tool's name.
- **Colour.** The reason in `--text-2` (7.2:1), the count in `--text-3` (4.8:1). The beam is the only green, and it means what green means here: something is working.
- **States.** "Waiting for the model" (nothing known yet); "Reading the conversation" with the time so far; "Waiting for the reply drafts to finish" with how long he has waited; "The GPU is cooling" with "starts in 42 s". The words come from the server's queue, not from a timer that invents phases.
- **Motion.** A new reason rolls in from below through a 3 px blur while the old one rolls out above (460 ms in, 320 ms out). The beam is the app's one looping mark; the library's spinner and the band that swept over its label were not taken, so there is still one kind. Reduced motion: no roll, the beam stands still.
- **Library.** `kit/affect/ThinkingLoader.tsx`: affectUI's Thinking Loader, clean, in its plain form (MIT). transitions.dev's thinking-states and reasoning-stream were read and not taken: both add a shimmer over the text, a second looping mark, and the model sends no reasoning to stream.
- **Kept.** All four reasons, the elapsed clock and the countdown, the live status for screen readers.

## 4. Composer

- **Job.** Write the next message and send it; stop a reply that is being written.
- **Seen first.** His own words, in serif, in the one filled field of the page. The button is a faint arrow until there is something to send, then the view's one ink button.
- **Space.** One rounded box (radius 20) of 46 px at rest: 24 px lines with 11 px above and below, 16 px of inset, the 32 px button 7 px from the right and bottom edges, so it rides the bottom edge while the text grows to eight lines and then scrolls.
- **Colour.** `--surface` with a hairline that becomes `--text-3` when the field has focus (the caret shows where he is; the button keeps the 2 px ring). Placeholder `--text-3` (4.7:1 on the field). Ready: ink with `--on-solid`. Stop: the `--hover` ground with a red square, the app's one red control, and a red wash under the pointer.
- **States.** Empty (the arrow is a mark, not a button: `aria-disabled`), ready, running (Stop), disabled (60%). The tip says "Send (Enter). Shift+Enter starts a new line".
- **Motion.** The field follows the text's height on a spring with no overshoot. On send the arrow leaves upward and a new mark rises in: the square when a reply starts, the arrow again when it ends. Reduced motion: a plain fade and no spring.
- **Library.** `kit/arc/ChatComposer.tsx`: the composer of Arc's Chat Thread (MIT), with its mirror autosize; Stop taking Send's place is BoardUI's agent composer (MIT), whose attach button, model chip and status row have nothing to show here.
- **Kept.** Enter sends, Shift+Enter breaks the line, a composition in progress (IME) is left alone, eight lines then scroll, Stop while running, sending is refused while a reply is written, focus stays in the field.

## 5. The empty chat and the page frame

- **Job.** Start a conversation; and say plainly when there is nothing to show.
- **Seen first.** The greeting in serif 28, then the composer with the caret already in it. One quiet line under it gives the two keys; the same line turns into the red sentence if the chat could not be started, so nothing moves.
- **States.** A session with no messages: "Nothing has been said here yet." An address that is no session: one sentence with a link to a new chat, and the composer disabled. Starting: the composer is disabled until the session exists.
- **Library.** None new: the composer of entry 4. Arc's empty-state belongs to the shell's agent and was not needed for one sentence.
- **Kept.** The greeting by time of day, the first message creating the session and moving to it.

## Chat: done and left (stopped early at the owner's request)

- Done, one commit each: tool calls, the thread (bubbles, actions, pinning, streaming words, code blocks, tables), the wait line, the composer, the empty chat and frame. `tsc` and the build are clean; dark and light were checked for entries 1 to 4.
- Left: the empty chat and the two empty-thread sentences were checked in dark only; reduced motion and a touch screen were not looked at in a browser (their rules are in the CSS); Skills uses the same `Markdown`, so its code blocks and tables changed with it and were not screenshotted.
- Not taken though assigned: Arc `copy-button` and `text-shimmer`, BoardUI `agent-thinking`, `agent-log`, `composer-loader`, beUI `agents/*`, transitions.dev `reasoning-stream`, `thinking-states`, `icon-swap`, `success-check`: each would have been a second copy of something already here or a second looping mark.

---

# Projects, Skills, Settings, Job Manager

## 1. Projects: the project row, Now building, Add a project, the empty page

- **Job.** Say what he is building in one line; for each project, decide whether Asterick may read its repository and may post about it; look at what was shipped when he wants to.
- **Seen first.** The line "Now building", because every chat reads it. Then the list: a name, and at the right edge the two switches under their column headings. Before, every project printed two sentences beside two switches ("Read repo: commit subjects count as context in chat", "May post about this: drafts of build updates are allowed"): 70 sentences for 35 projects. They are two column headings now, and the sentences are said once under the list and as the headings' titles.
- **Space.** Three parts 48 px apart: the line, the list, the form. A project is a row between hairlines, 16 px above and 8 px below: the name row (28 px: name, a status word, Refresh and Remove, the two switch columns of 72 and 64 px), the summary in `--t-ui`, one line of facts in `--t-meta`, then the fold of the build log (40 px). A project with no commits says so at the end of its facts line and has no fold, so the 28 paused repositories take three lines each, not five. The form is two fields across, then two full rows, labels above the fields (a placeholder is not a label).
- **Colour.** Ink only, plus the green of a switch that is on. Name `--text` 500, summary `--text-2` (7.9:1 dark, 7.2:1 light), facts and column headings `--text-3` (5.2:1, 4.8:1). "paused" and "private" are words in `--text-3`, not chips. The form's one button is the only filled thing on the page. Red only for an error sentence.
- **States.** Loading: three rows of lines in the shape of a project. Empty: "No projects yet" with one sentence, the column headings hidden, the form right under it. Error: one red sentence with "Try again". Refresh: idle, "Reading" with a spinner, then the result ("3 new commits, 1 left out") with a drawn tick for 2.4 s. Save and Add do the same ("Saved", "Added"); Save is dimmed until the line differs, and the count "142 of 200" appears only then. Remove asks once ("Remove?") and gives up when it loses the focus. A failed switch, refresh or remove grows one red line under the facts.
- **Motion.** The fold follows its content's height on Arc's smooth spring; the chevron turns on the snappy one. In the log a day opens by height, its commits fading in one after another (35 ms apart, capped at eight) down a hairline that draws itself. Button labels crossfade and the width follows without overshoot. Errors grow in and collapse. All of it lands in one step under reduced motion.
- **Library.** `kit/arc/TreeView.tsx` (Arc Tree View, MIT): the build log, one branch per day with its count and lines added and removed, a commit per leaf with its folders. `kit/arc/Accordion.tsx` (Arc Accordion, MIT): the fold around it, showing the latest subject while closed. `kit/arc/ActionButton.tsx` (Arc Action Button, MIT): Save, Refresh, Add project. `kit/arc/Alert.tsx` (Arc Alert, MIT, as a line without a box): every error on the page.
- **Kept.** The link on a project's name, both switches, Refresh, Remove with its confirmation, "left out" with its reason as a title, the 14 days of commits with folders and line counts, Enter to save and Escape to put the saved line back, the four fields of the form, the sentence about syncing and the link to X Manager. The log has the whole tree keyboard: arrows, Home, End, Enter.
- **Changed place.** The two switch sentences moved to the column headings (and their titles) and to the line under the form. "Read 6 min ago · last commit Dec 13" joined the facts line. Refresh moved from the end of that line to the name row, beside Remove. "Show all 158" is gone: the log opens as days, and a day opens to all of its commits. The newest day is open already when it has ten commits or fewer.

## 2. Skills: the list and an opened skill

- **Job.** See which playbooks the agent has, what each is for and what it costs to read; open one and read it.
- **Seen first.** The names, in one column at the left edge. Beside each, what it is for; at the right, its tokens. Before, every row carried `v1` and `460 tokens` as two chips after the name (12 times "v1"); the version is now inside the opened skill and the tokens are a column of numbers under one heading.
- **Space.** Each group is 32 px under the one before: its title, then its sentence, whose line also carries the heading "Tokens" for the number column. Rows on hairlines in three columns: name 160 px, the description (it wraps to two lines at most at this width; nothing is cut), the number 48 px, the chevron. One-line rows are 40 px, two-line rows 58 px, with the number and the chevron on the first line. Opened: "Use when" and "Version" as a small list on the same two columns, 16 px, then the playbook at the full width of the column.
- **Colour.** Name `--text` 500; description `--text-2` (7.9:1 dark, 7.2:1 light), full ink under the pointer and when open; headings and list labels `--text-3`. The playbook is serif, as words written for the agent. Amber in two places only: a skill's warnings (the count in its row, each warning as a line when opened) and the index meter when the index is at its limit, which it is now (12 of 12).
- **States.** Loading: a title and four rows of two lines in the list's columns; an opened skill shows five lines of text until its file arrives, so the row does not jump twice. Empty: one sentence. Error: one red sentence with "Try again", for the list and for a file. A skill with reference files gets a switch between "Playbook" and each file.
- **Motion.** The row opens on Arc's accordion: height on the smooth spring, the content settling 6 px with a 2 px blur, the chevron on the snappy spring. The meter's bar grows once and its number rolls. Reduced motion lands all of it in one step.
- **Library.** `kit/arc/Accordion.tsx` (Arc Accordion, MIT), one per group; several skills can be open at once. `kit/arc/Meter.tsx` (Arc Usage Meter, MIT) for the index. `kit/arc/SegmentedControl.tsx` through `ui/SegmentedControl` for a skill's files. `kit/arc/Alert.tsx` for warnings and errors.
- **Kept.** The intro, the index figures, the three groups with their sentences, name, description, "Use when", version, tokens, warnings, the reference files, the playbook without its header line.
- **Changed place.** Version moved from the row into the opened skill. "Use when" is shown as soon as the row opens, as before, but under the row instead of inside the button. The file buttons became one segmented control.

## 3. Settings: the section list, Providers, the quota tables, Local model, System, Phone access

- **Job.** Look up which model does which work and what is left of today's quota; start or stop the local model; see whether the laptop is under strain; open the app to a phone.
- **Seen first.** In Providers, the two rows that cannot take work: a red bar and "Used up for today" with a cross. In System, the four rings, and of those the temperature when it is amber or red. In Phone access, the state in one line and, when it is on, the code.
- **Space.** The section list (176 px, sticky) and a body of at most 736 px, 48 px apart; parts of a section 48 px apart, each a title, one sentence and its content 12 px apart. "Who does what" is the Skills layout again: the kind of work in a 160 px column, its models in order beside it, today's counts on a third, smaller line. Before, the name sat above the chain and the chain ran the full width. Quota rows are 36 px; "Left today" is a 40 px bar of what is used, then "198 of 500" set right, so the bars stand in one column. Four rings of 112 px in one row (two by two under 560 px), the label and one line under each. The model queue is rows of 36 px in columns (what, who asked, how long). A preset is 44 px: name, the RAM it needs, Start or Stop; its sentence under the name.
- **Colour.** Ink. A ring is full ink on a 12% tint of itself; from the warning temperature it and its word turn amber ("Hot"), from the limit red ("At the limit"), and both thresholds are notches in the track, so the limit is visible before it is reached. A quota bar is `--text-3`, red when used up. The busiest app's bar is full ink, the others `--text-3`. Green only for what runs: the dot of the loaded model, "in use", the phone tunnel while it is on. Amber: a key that rests (diamond), memory that is tight, a missing key. No primary button in Providers or System (Start is one of four equals); Phone access has one, "Turn on phone access".
- **States.** Loading: routes as four rows of lines; tables as the table's own skeleton; the rings are drawn empty with a dash, in place, and fill when the first reading arrives. Reading missing (no nvidia-smi): empty ring, dash, the reason as the line under it. Stream lost: an amber line "Updated 12 s ago. Reconnecting…" grows in and the readings dim to 55%. Error: one red line with "Try again". Start and Stop: "Starting" or "Stopping" with a spinner, then "Loading" or "Stopped" with the drawn tick; the toast still says how long it takes. Phone off: one sentence and the button. The code field (a job's one-time code) nudges side to side once when a code is refused and its ring turns red.
- **Motion.** The section fill glides between sections (morph spring). Rings fill once when seen, slower and without overshoot, then follow each reading on the morph spring while the number counts; the word changes as the count crosses the threshold. Bars slide on one spring. The password field's eye draws a slash across itself and the value resolves from a 2 px blur. Code characters rise into their boxes; a pasted code lands as a wave; one ring glides between boxes. Reduced motion lands everything in one step.
- **Library.** `kit/arc/Gauge.tsx` (Arc Gauge at full size, MIT) behind `ui/Gauge`. `kit/arc/Progress.tsx` (Arc Progress, MIT, the bar alone) in the quota and the apps tables. `kit/arc/Selection.tsx` (the selection fill of Arc's Tree View) in the section list. `kit/arc/OtpInput.tsx` (Arc OTP Input, MIT) behind `ui/CodeInput`, which also shows the pairing code read-only. `kit/arc/PasswordField.tsx` (Arc Password Field, MIT) behind `ui/SecureInput`. Also `Accordion` ("Other work"), `Meter` (xAI's daily cap), `ActionButton` (Start, Stop), `Alert` (errors, memory, the stale stream). The tables are `ui/DataTable` as it is.
- **Kept.** Every route with its order and today's counts, "stays local" with its title, "Other work", the reset time, both tables with every column, the titles on a state (the last 429, which model rests until when, why a key was refused), the xAI figures and the steps to set its key; the loaded model's name, context and sight, the memory warning, every preset with its sentence and RAM, the toasts; all four readings with their sources and limits, the model's state and speed, who holds the model and who waits and for how long, cooling, the apps with processes, the watchdog's state and last trip; the link, the code, the count of paired phones, Turn on, Turn off, "New code, sign phones out". `ui/CodeInput` and `ui/SecureInput` keep their props.
- **Changed place.** Today's counts of a route moved from their own line under the chain into the chain's cell. "Updated every 2 s" moved from above the apps table to under it. The RAM a preset needs moved out of its sentence into a column. "Paired phones" moved from the list of facts to the end of the button row. `ui/Gauge` lost `fraction`, `ticks`, `tone` and `word` for `max` and `thresholds` (System is its only user).

## 4. Job Manager › Queue: the job to decide, the approval, what needs you, the search bar, the strip

- **Job.** Decide each new job (apply, skip, save), give the last yes before an application is sent, and answer what a run asks for (a code, a password, a question).
- **Seen first.** The focused card's title and its one filled button, Apply. In Approvals, the picture of the filled form and "Submit application". In the strip, only a number that is not zero.
- **Space.** Cards 8 px apart in the 720 px column. A card: title and fit on one line, one line of facts (company, place, mode, age, source, pay), two reasons. The focused card grows by the rest of the reasons, three lines of the posting behind a hairline, and the actions: Open posting at the left, Save, Skip, Apply at the right. An approval is one card with 24 px padding: title, a line saying how long it has waited, the browser tab (11 parts) beside what the agent will do (9 parts), the two buttons at the right. The search bar is one row of four fields and Find, with the sources and the last search's result on one line under it.
- **Colour.** Ink. Fit is a number with a 40 px bar: full ink from 75, `--text-3` below. Before, the score stood beside a chip saying "Apply", the word of the button under it; now only "Stretch" is printed. Amber is the square and line of an approval that waits and the count "waiting on you"; green is the dot before "runs live"; a zero in the strip is `--text-3` at normal weight. One filled button per view: Apply on the focused card, Submit application, Find.
- **States.** Loading: three cards of lines. Empty: one sentence, and for jobs the one button "Find jobs". Error: a red line with "Try again". Find: "Searching" with a spinner, then "12 matches" with the drawn tick for 2.4 s, while the line under the bar names what is being searched and then the counts of the last search; a failed search is a red line and a toast. A refused code or password: the red line grows in and the code boxes nudge once. Approval failure: a red line above the buttons. Decided cards leave with the swipe, and the toast keeps Undo for five seconds.
- **Motion.** The focused card opens on the grid-row fold (250 ms). Strip numbers roll digit by digit. Find's label crossfades with its width on a spring. All off under reduced motion.
- **Library.** `kit/arc/Progress.tsx` in `ui/Score` (the fit bar). `kit/arc/Meter.tsx`'s rolling number in `ui/StatStrip`. `kit/arc/ActionButton.tsx` for Find. `kit/arc/Alert.tsx` for errors. `kit/arc/OtpInput.tsx` and `PasswordField.tsx` in the handoff dialog. `ui/Fold`, `ui/Swipeable`, `ui/Dialog` and the segmented control as they are. Arc's `select` and `combobox` were not taken for "Posted within": both are built on Radix, and the native select stays.
- **Kept.** Arrows up and down, right to apply, left to skip, S, O, Ctrl Z, the swipe, Open posting, Save, Skip, Apply; the confirmation dialog whose focus starts on Cancel; Decline; the live picture with zoom and refresh; every prompt's button and dialog; Dismiss on a failed run and its run view; all four fields, both source switches (remembered), the LinkedIn note; the four strip numbers as links.
- **Changed place.** The keys moved from the legend under the deck onto their buttons (O, S, ←, →); the legend keeps the two without a button. The source of a job moved from the card's foot into its facts line, with the pay. The LinkedIn note is the line under the bar until a search has run, then the switch's title. The result of a search moved from its own line to that same line.

## 5. Job Manager › Jobs and Tracker: the tables and the job panel

- **Job.** Find a job among all tracked ones, change its status, apply; follow the ones in the pipeline by stage; read one job in full beside the list.
- **Seen first.** The role, in the only column at weight 500. Then the fit number, right-aligned. Controls are not seen until a row is under the pointer.
- **Space.** Jobs: the search bar, the status filter with counts, then rows of 40 px: checkbox, role over company and place, posted, fit, status, actions. Tracker: one group per stage, the stage's name on a hairline with its count at the right edge, rows under it, 16 px between groups; Closed is folded. The panel (440 px): the buttons, the fit with its bar and reasons, facts as a two-column list (label 112 px), runs, the posting.
- **Colour.** Ink. The fit is a number, with "Stretch" or "Poor fit" as a quiet word before it; before, every row had a chip that mostly said "Apply". The status menu is a word in `--text-2` with no outline until its row is hovered or it is focused. Apply in a row is an outlined button; the one filled Apply is in the panel (and in the bulk bar while rows are ticked).
- **States.** Loading, empty and error are the table's own. Tracker: rows of two lines while loading, one sentence when empty, a red line with "Try again". Row actions (Apply, open posting, remove) appear on hover, on keyboard focus inside the row, and on the selected row; always on touch. "Fetch full details" says "Fetching", then "Fetched" with the tick.
- **Motion.** The Closed fold on Arc's accordion springs. The panel's own slide is unchanged. Reduced motion: none.
- **Library.** `ui/DataTable` as it is (another branch rebuilds it on Arc's sortable table with the same props). `kit/arc/Accordion.tsx` for Closed; `kit/arc/Progress.tsx` through `ui/Score` in the panel; `kit/arc/ActionButton.tsx` for Fetch full details; `kit/arc/Alert.tsx`. `ui/ContextPanel` is unchanged.
- **Kept.** Select one or all, the bulk bar (Apply, Skip, Remove, Clear), every status in the menu, Apply, open posting, remove with its dialog, Hide poor fits, keys 1 to 6 in the tracker, the stage menu, notes, last activity, Direct apply, the facts, past runs, Esc to close the panel.
- **Changed place.** The status and verdict words at the top of the panel moved into the facts list ("Status") and into the fit line. A fit's reasons are also the title of its cell in the table.

## 6. Job Manager › Runs: the run rows and an opened run

- **Job.** See what the agent is doing now and what it did; open one run to follow its steps and its browser tab; stop it or give it what it asks for.
- **Seen first.** The rows with an amber edge: runs that wait for him, each with its one button. In an opened run, the step in progress (a green ring) or the step that failed (red, with its output already open).
- **Space.** Groups by time (Now, Queued, Today, Yesterday, a date), 12 px apart, each a quiet label and rows of two lines. The panel: state, elapsed time and Stop on one line; what the run waits for; the tab at 16:10; then the log. A step is 28 px: an 18 px marker, the words, the duration at the right edge, a chevron when there is output. Markers are joined by a 2 px track.
- **Colour.** A done step is an ink tick in a hairline circle; the track behind finished steps is ink at 30%. In progress: green ring and dot, the one green in the panel besides "Live". Failed: red marker, red words, output in `--text-3`. A note the agent wrote has no circle, only a dot, and is `--text-3`. Before, a live row was filled grey and a done run printed "done"; now only a run that waits is marked, and "done" is the tick alone. The buttons in rows are outlined: with three runs waiting there were three filled buttons.
- **States.** Loading: four rows of two lines. Empty: one sentence. Error: a red line with "Try again". No steps yet: one sentence. More than twelve steps: "Show 9 earlier steps" above the log. Stop: "Stopping", then "Stopped". No tab: the dashed frame with Retry, as before.
- **Motion.** A marker's glyph changes in place: the dot shrinks away, the tick pops in and draws its stroke. The ring grows from behind the marker. The track's fill scales down from the finished step on the smooth spring. Output opens on the grid-row fold. Reduced motion: all in one step.
- **Library.** `kit/arc/StepLog.tsx`: Arc's Stepper (MIT) in its vertical form, turned from a path into a log. `kit/arc/ActionButton.tsx` for Stop, `kit/arc/Alert.tsx` for the error. `ui/FeedRow`, `ui/ContextPanel` and `jobs/Screenshot` as they are. affectUI's progress tracker was read and not taken: Arc's stepper already had the marker, the track and the drawn glyphs on our stack.
- **Kept.** Selecting a row opens the run and selecting it again closes it; the step a live run is on and its elapsed time in the row; the first line of a failure; Review, Enter code, Enter password, Answer, Open; Stop; the live tab with zoom and refresh; every step with its duration and output; hidden output for steps that typed something; the run's result.
- **Changed place.** Live runs gained the label "Now". "done" is no longer printed under a finished run; "queued" and "stopped" became "Waits for the run before it" and "Stopped by you".

## 7. Job Manager › Profile

- **Job.** Keep what the agent applies with right: the resume file, the details, the saved answers.
- **Seen first.** The resume as one row: file mark, name (opens the file), "read 11d ago", Replace at the end.
- **Space.** One reading column, 45 rem. The resume row is also the drop target. Details are settings rows like Setup's limits: label and its hint on the left, the field on the right (24 rem), hairlines, 44 px. Saved answers: each question a row with its answer as the quiet figure; opening it shows the answer, edited in place. Save sits at the foot, sticky. "What the agent knows" is the experience read from the resume as prose. Memory stays last.
- **Colour.** Labels `--text-2` (ink on hover and focus), hints and answer previews `--text-3`, experience prose `--text-2` with the role in ink 500. One ink button: Save.
- **States.** Dragging a file over the row: a dashed `--text-3` outline and "Drop to replace"; a wrong type is refused in a red line with a short shake. Upload: the button says "Reading the resume". Save is disabled until something changed ("Unsaved changes" beside it), then "Saving", "Saved". The comma lists keep what is typed (a comma or space can be typed now) and are split when saved.
- **Motion.** The refusal shake, the accordion's spring, the button's label swap. Reduced motion: no shake, panels land at once.
- **Library.** `kit/arc/FileDropzone.tsx` (Arc file-dropzone, MIT: its drag state machine, accept check, refusal and keyboard path, without the big box), `kit/affect/FormField.tsx`, `kit/arc/Accordion.tsx`, `kit/arc/InlineEdit.tsx`, `kit/arc/ActionButton.tsx`.
- **Kept.** Upload and replace by button or drop, the file link, every field and saved answer, Enter in a field saves, the section links, the memory.

## Where this tab stands

- **Done (one commit each):** 1 Projects, 2 Skills, 3 Settings, 4 Job Manager › Queue, 5 Jobs and Tracker, 6 Runs.
- **Not reached:** 7 Job Manager › Profile (`ProfilePage.tsx`, `ProfileEditor.tsx`) is unchanged. The plan was Arc's `file-dropzone` for the resume and `ActionButton` for Save.
- **Not rebuilt:** `ui/ContextPanel`, `ui/FeedRow` and `ui/Chip` are used as they were. Arc `select`, `combobox` (both need Radix), `onboarding-checklist`, and affectUI `progress-tracker`, `change-summary`, `otp-input`, `tree-view` were not taken.
- **Seen by screenshot in one theme only:** the Jobs table and job panel (dark), the Tracker (light), the queue cards (dark). The search bar's Find states were not exercised.
- **For whoever merges:** `kit/arc/Meter` draws an empty bar unless its parent renders once more after mount; `SkillsPage` works around it, and the xAI meter in Settings relies on the page's 10 s refetch.

---

# Left over, and sign-ups not made

This pass stopped before every tab was finished. What is done and verified, and the direction for each component still open (with the library piece and a code sketch), is in `ui-direction.md`.

- **Sign-up not made:** bencho.dev (free, needed for its code pane). Wanted from it: Context meter, Confirm send, Rolling counter.
- **Paid, nothing copied:** horizonx.so.
- **Dependencies:** added `tailwindcss` and `@tailwindcss/vite` (dev); removed `cmdk` (the palette runs on Arc's code now).
