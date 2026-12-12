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

<!-- rest: entries go under this heading -->

---

# Left over, and sign-ups not made

<!-- end -->
