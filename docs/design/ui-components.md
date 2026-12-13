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

<!-- rest: entries go under this heading -->

---

# Left over, and sign-ups not made

<!-- end -->
