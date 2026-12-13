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

## Where this tab stands

- **Done (one commit each):** 1 Projects, 2 Skills, 3 Settings, 4 Job Manager › Queue, 5 Jobs and Tracker, 6 Runs.
- **Not reached:** 7 Job Manager › Profile (`ProfilePage.tsx`, `ProfileEditor.tsx`) is unchanged. The plan was Arc's `file-dropzone` for the resume and `ActionButton` for Save.
- **Not rebuilt:** `ui/ContextPanel`, `ui/FeedRow` and `ui/Chip` are used as they were. Arc `select`, `combobox` (both need Radix), `onboarding-checklist`, and affectUI `progress-tracker`, `change-summary`, `otp-input`, `tree-view` were not taken.
- **Seen by screenshot in one theme only:** the Jobs table and job panel (dark), the Tracker (light), the queue cards (dark). The search bar's Find states were not exercised.
- **For whoever merges:** `kit/arc/Meter` draws an empty bar unless its parent renders once more after mount; `SkillsPage` works around it, and the xAI meter in Settings relies on the page's 10 s refetch.

---

# Left over, and sign-ups not made

<!-- end -->
