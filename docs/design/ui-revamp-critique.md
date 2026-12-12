# UI revamp: critique and direction (2026-12-13)

Written before any code changed. The screenshots it refers to are in `%TEMP%\xpr-shots\` (X Manager) and `%TEMP%\xpr-shots\before\` (the other pages).

## 1. Where the UI is noisy, and why

The three-tab X Manager put every control in the right place. It is still noisy because every fact on a page is drawn at the same strength: boxed, coloured, labelled in mono, and visible at once. Nothing is wrong with any one element. There are too many of them and they all ask to be read.

### Today (`today.png`)

| What | Count on one screen | Why it is noise |
|---|---|---|
| Green buttons | 4: three "Send" and "Suggest replies". Five "Send" buttons in all | A primary button means "the one thing to do here". Four of them on one screen mean nothing |
| Ticking `mm:ss` timers | 5 (two in the eyebrows, three at 18 px in red) | Five numbers change every second. Three are red although nothing is wrong: a post that is 43 minutes old is not an error |
| Chips | 11: `Reach` (blue) ×4, `Question` ×2, `Adds a detail`, `Take`, `6 replies here · usual 55.5 views` (green) ×3 | Three colours of label for facts that do not change what he does |
| "How this was made" | 5, one under every card | The same fold repeated. It is for an audit, not for a decision |
| Vision descriptions | 7 lines under one post ("Image 1 read by Gemini · gemini-3.1-flash-lite: The image displays the flag…") | It describes a picture that is drawn right above it. It is the writer's input, not his |
| The two channel boxes | 2 boxes, each with a status ring, a bold name, a sentence, a three-way switch, a count, a row of ticks and three or four facts | Nine things to say "Draft, 3 of 8". The boxes are the heaviest objects on the page and are not what he came for |
| Ready card | about 14 parts: mono eyebrow, timer, two chips, a mono line of four facts, the post, the reply, a check line, `100/280`, four buttons, a fold | "Passed every check" says what the heading "Ready to send" already said. The character count matters only near 280 |
| "Other fresh posts" card | about 30 parts: timer, two chips, Dismiss, the whole post with its picture and four counts, the vision lines, two options each with a chip, a count, Edit and Send, then Write again, Draft a quote, the fold, "Already replied from X?" | These are the posts with *no* draft that passed. They are second in importance and take three times the room of the ready ones |
| Header pill | four bordered segments and a red-outlined button | Five boxes above the tabs, one of them blue, one red |
| Hues in use | green, blue, red, amber | Four meanings of colour on one page, and two of them (blue `Reach`, red timers) mean nothing he must act on |

### Posts (`posts.png`)

- **Six pill links** above the first section, as heavy as buttons, for a page that scrolls.
- **A mono caption at the right of every section head** ("X holds these and publishes them at their time", "every send, skip and failure, with the work behind it"). They explain a heading that is already clear.
- **The log is a column of twelve coloured chips**: green `Posted` ×7, grey `Skipped` ×2, red `Failed` and `Never turned up`, blue `Dry run`. Seven green boxes say "nothing to see"; the two red ones are lost among them. Filter counts show zeros (`Sent 0`, `Skipped 0`, `Failed 0`).
- **Seven bordered stat boxes** with mono labels. Four of the seven sub-lines say "no earlier N days to compare", which is the absence of a fact, printed four times.
- **Three tables and three lists** with mono captions under the chart, all open. "Top posts" floats in the middle of its column because the grid stretches it (a layout bug).
- **The chart sits in a box** inside a page of boxes.

### Setup (`setup-accounts.png`, `setup-automation.png`)

- **Accounts**: 24 rows, each with a `Pinned` chip (13 of them), a mono line of three facts, a green uppercase `AUTO` label, a switch, a pin and a cross. That is 24 `AUTO` labels, 24 switches and 48 icon buttons in one column. The label says what a column heading would say once. Five fact chips sit above the list.
- **Automation**: three boxes at the top (one blue, for the dry run), five uppercase mono group titles (`CAPS`, `HOURS`, `KINDS`, `GAP`, `REACH`), four `ceiling N` chips, four green-bordered checkbox pills, and mono units.
- **The rail** has a mono sub-line per section that is cut off with an ellipsis.

### The rest of the app (`before/*.png`)

- **Sidebar**: mono "Workspaces" and "Recents" labels; three service marks always shown, two of them saying "fine".
- **Skills**: every row is a grey slab. This is a bug, not a style: the row is a `<button>` whose default background was never reset. Two chips per row (`v1`, `460 tokens`) and a mono "Use when" line.
- **Projects**: `active` and `private` chips, a mono line of facts, and "Recent build log" at section size under every project with eight commits, each with a mono path line. The page is mostly git log.
- **Settings**: the nav is four filled slabs. The quota tables print `Ready` as a chip eleven times; the four rows that are not ready (red `Used up for today`, amber `Resting until`) are the only ones that matter.
- **Job Manager**: two green buttons on one screen ("Find jobs" and "Find"), a strip of four zeros, a card with a green border, a score beside a chip that repeats the button's word (`100 Apply` next to "Apply"), and a legend of seven keys.
- **Chat** is already calm. It is the model for the rest: serif words, one control, nothing else.

### The pattern behind all of it

1. **Mono is used as "quiet", and it is not quiet.** `--t-meta` is 12 px Geist Mono and almost every secondary fact uses it. A monospaced line reads as data, so the eye tries to parse it. The code has 137 places that set a line in mono.
2. **A chip is used for any fact.** A filled, coloured box is the loudest way to show a word. The app has eight chip tones.
3. **A border is used for any group.** Card inside section inside page, each with a line around it.
4. **Status is printed when it is normal.** `Ready`, `Posted`, `active`, `Passed every check`, a tick beside "Bridge".
5. **Everything is open.** The audit trail, the limits, the picture descriptions and the second option are all on screen before he asks.
6. **Green means two things**: "press this" (buttons) and "this is on" (switches, ticks, chips). So green is everywhere.

These are also the common marks of a generated UI: neon accent on near-black, uppercase mono labels, chip soup, a bordered card around everything.

## 2. Direction

### The choice: keep our tokens, and restrain them. No Tailwind, no shadcn.

I checked each of the ten sites against its licence file, registry and source before deciding (details in `overnight-ui-changes.md`).

| Route | Cost | Gain |
|---|---|---|
| **Tailwind v4 + shadcn-style primitives** | Every one of about 150 components and 95 kB of CSS restyled into class strings. Days of work, a regression risk on every screen, and for the length of the move two styling systems side by side. Global resets must move into a layer or they override the utilities | Components from beUI, BoardUI, EvilCharts and Kobra paste in directly |
| **Keep tokens, change the tokens and the primitives** | One evening. The app already takes every colour, size and duration from `styles.css` and every control from `ui/`, so a change there reaches all pages at once | The same calm result, since the noise is in what is shown, not in how the CSS is written |

Why the gain of Tailwind is small here:

- **The noise is content, not components.** The fix is to remove, fold and demote. No library does that.
- **Two of the sites need no Tailwind at all.** affectUI is plain CSS with zero dependencies; Arc (uiarc.dev) is `.tsx` plus CSS modules on `motion` and lucide, which is our stack already.
- **The only calm kit that needs Tailwind is BoardUI,** and it also brings React Aria, Remix icons and its own theme of 578 custom properties. That is a second design system, not a library.
- **beUI's calm pieces are heavy** (its approval card is 35 files and pulls in a sound engine; its bar chart is 45 files). The catalogue is mostly decoration.
- **EvilCharts is Recharts plus Tailwind classes.** We already use Recharts; its ideas are a few SVG `<defs>`.
- **Kobra's free tier is eleven components**, none of which we lack (tabs, switch, accordion and button are paid). Its value is its numbers: durations, shadows, radii.
- **HorizonX is paid.** Its value is its restraint, which costs nothing to learn from.

So the sites are used as the owner meant them: as a standard for what a crafted interface looks like. Their ideas and their measured values go into our tokens. No code is copied and no dependency is added. If a later screen truly needs a ready-made data grid, Arc's (MIT, no Tailwind) is the one to take.

### What each reference teaches (and what we take)

| Site | What we take |
|---|---|
| HorizonX | Ink at alpha steps instead of many greys. Colour only for status. The primary button is ink, not a brand hue. A hairline *or* a shadow, never both. Metadata in sentence case at 12 px |
| Kobra | The sliding pill (250 ms, `cubic-bezier(0.22, 1, 0.36, 1)`, a face made of a half-pixel ring and a 1 px shadow). A 3 px focus ring at half strength. The palette: radius 14, 250 ms in, 180 ms out, 2 px blur |
| affectUI | The Tool Call Card: one 44 px row, status as an icon and a word, only an error coloured, detail behind a `grid-template-rows` expand, and it opens itself on an error. Email Draft: after the decision the card folds to a one-line receipt |
| transitions.dev | Accordion 250 ms on `grid-template-rows`. Tooltip in 150 ms, out 50 ms, after an 80 ms delay. Modal in 250, out 150 |
| EvilCharts | No axis lines or tick marks. Dashed grid on the value axis only. The hovered bar keeps full ink and the others fall back. An unfinished day is hatched |
| Arc | Confirms the approach: tokens as CSS custom properties, components as CSS plus `motion` |
| BoardUI | Table and stat conventions: numbers right-aligned and tabular, labels above values, no box per stat |
| beUI, libraries.dev, bencho.dev | Nothing. They are effects (beams, orbs, metal, magnets), which is the opposite of the brief. Our one "thinking" beam stays the only such mark |

## 3. The design system

One idea: **Asterick reads like a well-edited page.** Words he will send are set in serif. Controls are sans and stay out of the way. A state is a word, and it is printed only when it is not the normal one.

### Type

Three faces, each with one job. No new font is added.

| Face | Job |
|---|---|
| Source Serif 4 | Page titles, section titles, the greeting, and any words that will be published or were written for him (drafts, replies, chat answers) |
| Geist | Every control, label, table and piece of metadata |
| Geist Mono | Code, keys (`Ctrl K`), environment variable names. Nothing else |

| Token | Size / line | Use |
|---|---|---|
| `--t-greeting` | serif 28 / 34 | Chat greeting |
| `--t-page` | serif 24 / 30, 500 | Page title |
| `--t-section` | serif 19 / 26, 500 | Section title |
| `--t-draft` | serif 17 / 26 | A draft or reply he may send |
| `--t-body` | sans 15 / 22 | Body |
| `--t-ui` | sans 14 / 20 | Controls, rows |
| `--t-caption` | sans 13 / 18 | Secondary lines |
| `--t-meta` | sans 12 / 16, tabular | Metadata. **This was mono; it is now sans**, which removes mono from every label at once |
| `--t-stat` | sans 24 / 28, 500, tabular | A headline number |

No uppercase labels and no letter-spaced text anywhere.

### Spacing and shape

- The scale stays 4, 8, 12, 16, 24, 32, 48. Sections on a page are 48 apart; parts of a section are 16 apart.
- Radius: 6 for a control, 10 for a card, 14 for a dialog and the palette.
- **A group is made by space and a hairline, not a box.** A bordered card is kept only for one thing that waits for a decision (a ready reply, a story version, a job to decide). Nothing is boxed inside a box.
- Borders are the text ink at 8 to 10% alpha. A surface has a hairline or a shadow, never both. Shadows are for things that float (menu, dialog, toast).

### Colour

Ink does the work. There are two accents and each has one meaning.

| Colour | Meaning | Where |
|---|---|---|
| Ink (`--text`, and 64% and 46% of it) | Everything, including the primary button | Text, icons, the one primary button of a view |
| Green (`--accent`) | "This is on and working" | A switch that is on, Auto, the running dot, a sent tick, the brand mark, the focus ring |
| Amber (`--attention`) | "This needs you" | A pause, a count of things waiting, a limit reached, a post about to go stale |
| Red (`--danger`) | "This failed", and Stop | Errors, a failed row, over the character limit, the Stop button's text |

Blue (`--info`) is retired: nothing in the app needs a fourth meaning. A dry run is said in words. Green is no longer a button colour, so it is no longer everywhere.

### Status without chip soup

1. **The normal state is not printed.** A model that is ready, a post that was posted, a project that is active: the row simply is there. Only the exception gets a word.
2. **A state is a small shape and a word in the text ink**: ring = off, square = waits for you, dot = running, diamond = paused, tick = done, cross = failed. Shape first, so colour is never the only signal.
3. **Only attention and failure are coloured.**
4. **A chip is now a plain word**, not a box. Two side by side are separated by a middot. There is one chip look instead of eight.
5. **A column heading replaces a label repeated per row** (the 24 `AUTO` labels become one "Auto" above the switches).
6. **A count is a number**, not a pill, unless it counts things that wait for him.

### Density

- One primary button per view region; every other action is a text button or an icon.
- A row is one line, 36 to 44 px. A second line of facts appears on hover, on focus or on opening the row.
- Row actions that are not the main one (pin, remove, dismiss, edit) appear on hover and on keyboard focus. On a touch screen they are always shown.
- A card shows what he needs to decide and nothing else: who, what they said, what he would say, the button. How it was made, the checks, the reach numbers and the picture descriptions are one "Details" away.
- Time left is said in minutes ("40 min left"), not as a running clock. It turns amber in the last ten minutes.
- Numbers that explain nothing are not shown ("no earlier 28 days to compare").
- At most two cards across.

### Motion

One curve (`cubic-bezier(0.22, 1, 0.36, 1)`), four durations: 80 ms for a hover, 150 ms out, 250 ms in, 300 ms for a change of size.

- A fold opens by growing its row (`grid-template-rows`), 250 ms, with its text fading in.
- The mode pill slides, 250 ms.
- Hover reveals fade in 120 ms with no movement.
- Nothing loops except the running dot and the one thinking beam while a writer works.
- `prefers-reduced-motion` turns all of it off, as now.

### Empty and loading

- **Empty**: one sentence in the secondary ink, set left where the content would be, with at most one button. No icon, no centred block, no box.
- **Loading**: grey lines in the shape of what is coming, at the same height, so nothing jumps. A spinner appears only inside a button that was pressed.
- **Error**: one red sentence where the content would be, with "Try again".

## 4. What must not change

- Every control stays reachable; a thing moved behind a fold or a hover is listed in `overnight-ui-changes.md`.
- Keyboard shortcuts keep their keys: the story card's, the reply card's (Ctrl+Enter, E, R), Ctrl+Z, G then X, the palette.
- The redirects from the old X Manager paths.
- The autopilot contract read through `ui/src/x/pilot.ts`.
