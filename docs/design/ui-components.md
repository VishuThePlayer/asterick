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

<!-- setup: more entries go above this line -->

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
