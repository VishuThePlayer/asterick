# Applyer style

The taste file for the web app (`apps/web`) and the extension side panel (`apps/extension/entrypoints/sidepanel`).
Tokens live as CSS variables in `apps/web/app/globals.css` and `apps/extension/entrypoints/sidepanel/style.css`.
Change the tokens here first, then copy them into both files.

## References (none from the web)

### 1. Braun ET66 calculator and its printed manual (Dieter Rams / Dietrich Lubs, 1987)
- SPACE: the body is a strict grid of identical cells; the space between keys is as considered as the keys.
- SPACE: the manual leaves wide outer margins and puts each instruction in its own ruled row.
- TYPE: one sans-serif for everything, small and set flush-left; labels are short nouns, never sentences.
- CONTRAST: a dark graphite body with warm off-white legends; nothing is pure black or pure white.
- CONTRAST: exactly one key (the `=` key) has a colour, so the eye knows where the action is.

### 2. Swiss International Typographic Style posters (Josef Müller-Brockmann, Zurich Tonhalle series, 1950s–60s)
- SPACE: an asymmetric column grid; large areas are left empty on purpose and that emptiness carries the layout.
- SPACE: everything hangs from one strong left edge; nothing is centred to look "balanced".
- TYPE: one grotesque in two or three sizes; scale jumps are big (huge headline, small text), no in-between sizes.
- TYPE: flush-left, ragged-right, tight leading on headlines, numbers used as structure (dates, indices).
- CONTRAST: contrast comes from size and position, not from decoration: no boxes, no shadows, thin rules only.

### 3. Japanese stationery catalogue (MUJI / Midori product catalogue, print edition)
- SPACE: products sit in ruled lists, one per row, with a fixed column for the item number and specs.
- SPACE: hairline rules separate rows instead of boxes; whitespace inside rows is generous and even.
- TYPE: item codes and dimensions are set in a monospaced or tabular face, small, in grey.
- TYPE: headings are tiny uppercase labels with wide tracking, placed above the content they name.
- CONTRAST: low-chroma neutrals throughout; only a single printed colour marks "new" or "selected".

## Tokens

| Token | Value | Notes |
|---|---|---|
| Typeface | Geist (sans) | One family. Geist Mono is the same family's data cut: numbers, ids, times, tiny uppercase labels. Nothing else. |
| Accent | `#ff5a1f` "signal orange" (Braun power-switch orange) | The only accent. Text on accent is `--bg` (dark ink), not white. Replaces the old purple `#7e64fb`. |
| Accent uses | primary button, active marker, focus outline, live indicator | Never as a fill for panels, never for decoration. |
| Neutrals (warm graphite) | `#121211` bg · `#0c0c0b` sunk · `#171716` surface · `#1e1e1c` surface-2 · `#2a2a27` line · `#3b3a36` line-strong · `#ecebe6` text · `#b3b1a9` text-2 · `#86847c` text-3 · `#5c5b55` text-4 | No blue/purple tint. |
| Status (semantic, not accent) | ok `#8fb573` · warn `#d9b44a` · bad `#e5484d` | Only on a 6px square marker and its label text. No tinted backgrounds. "Info" is neutral text. |
| Radius | `2px` controls, `0` sections | Square is the default. |
| Shadow | none | Separation is a 1px rule (`--line`). Overlays use a `--line-strong` border, still no shadow. |
| Spacing | 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 | Section gaps 32/48, row padding 12, control gaps 8. |
| Type scale | 11 mono label · 12 small · 13 UI · 15 reading · 20 title · 32 display · 40 numerals | Labels: 11px Geist Mono, uppercase, tracking .08em. Display: weight 500, tracking -.03em, leading 1.1. |
| Line | `1px solid var(--line)` | Rows, sections, columns. `--line-strong` for section tops and overlays. |
| Motion | 120ms ease-out, colour and opacity only | No scale-on-press, no slide-in springs. |

## Banned

- More than one typeface (Geist + its Mono cut only).
- More than one accent colour.
- Card grids (`repeat(auto-fill, minmax(...))` of boxed tiles). Use ruled lists.
- A centred hero with two buttons; a centred hero at all.
- Gradients of any kind (backgrounds, borders, fades, masks, glows).
- Glassmorphism: `backdrop-filter`, translucent blurred bars.
- Emoji used as icons or bullets.
- Pill-everything: rounded-full chips for status, counts, tags. Status = square marker + label.
- Drop-shadow stacks and glows (`box-shadow` with blur). Focus is a 1px accent outline.
- Icon tiles (an icon in a rounded square) as decoration.
- Large radii (more than 2px) and rounded bubbles.

## Parts (shadcn structure, re-skinned)

Structure follows ui.shadcn.com patterns (button variants, input + label, card header/content/footer, sidebar nav, dialog, badge, tabs); the skin does not.

- **Button**: `primary` (accent fill, dark ink), `secondary` (1px line-strong outline), `ghost` (text only). 32px, radius 2, weight 500.
- **Input**: 34px, transparent, 1px line; hover line-strong; focus 1px accent border. Label above, 11px mono uppercase.
- **Card → Section**: no box. A section is a top rule (`--line-strong`), a numbered heading (`01`, `02` … via CSS counter), body below.
- **Nav**: a table of contents. Each item is a ruled row with a mono index (`01 Chat`). Active = ink text + accent index + accent 2px bar.
- **Dialog / palette / drawer**: square, `--line-strong` border, solid dim backdrop (no blur), no shadow.
- **Badge**: square 6px marker + 11px mono uppercase label, no background.
- **Tabs**: text tabs on one rule; active has a 2px accent underline; counts in mono, no chip.

## Layouts

Written before building. Each screen hangs from one left edge.

### Shell
Left rail 232px, ruled right edge. Top: wordmark `applyer` with an 8px accent square, then a mono label "Job search agent". Nav is a ruled table of contents `01 Chat … 06 Settings` (mono index, label). Bottom: a three-row spec table (API / Extension / LLM) with square markers and mono values. Top bar 48px, solid, ruled bottom: breadcrumb `applyer / Chat` + hint on the left, connection badge and a square "Jump to… Ctrl K" field on the right.

### Chat
Three columns: chat list (264px, ruled), conversation, context rail (320px, ruled). Chat list: outline "New chat" button, mono label "Recent", rows with title and mono time; active row has an accent bar. Empty conversation: left-aligned on the reading column (720px): mono label, a 32px two-line headline, one paragraph, then a ruled, numbered list of 4 starter prompts (`01 …`). Transcript: each turn starts with a mono uppercase speaker label (`YOU`, `APPLYER` with an accent square); user text is a plain block with a 2px left rule, not a bubble. Tool calls are borderless mono rows under a thin left rule. Composer: a square field with a line-strong border, accent border on focus, square accent send key. Context rail: two ruled sections ("This turn" spec list, "Chat MEMORY.md" textarea), no boxes.

### Jobs
A ruled search section: one row of labelled fields (Roles wide, Location, Posted within, Max yrs) and the primary "Find jobs" at the right edge. Below: status tabs on a single rule with mono counts, filter controls right-aligned. The table has no outer box: a strong top rule, mono uppercase headers, hairline rows, square status markers, actions at the right. Detail drawer: square, ruled left edge, mono meta line, 20px title, fit reasons as a ruled list.

### Tracker
A single KPI strip: six cells divided by vertical hairlines, mono label above a 40px tabular numeral; "Follow-ups due" turns warn colour when non-zero. Optional "Follow up" section as a ruled list. Board: six columns separated by vertical hairlines (no tinted column boxes), mono uppercase column heads with counts; job cards are square hairline boxes.

### Runs
Run table as in Jobs. Opened log: a square sunk panel with a ruled header (title + status badge + line count), mono log lines with a fixed time column and glyph column; result and rating as ruled footer rows.

### Profile and Settings
A single column of numbered sections (`01 Resume`, `02 Basics` …), each opened by a strong rule, heading left, description below in text-3. Forms in a two-column grid. Engine modes are one segmented selector (cells sharing hairlines, the active cell has a 2px accent top bar), not tiles. Local model presets are a ruled list: name + detail left, Start/Stop at the right. Save bar is a ruled row.

### Command palette
Square dialog 560px, line-strong border, solid dim backdrop. Search row with a mono `Esc` key; group labels mono uppercase; the selected item gets surface-2 and an accent left bar.

### Extension side panel
Same tokens at a 13px base. Header: wordmark with accent square, connection badge (square marker + mono label). Sections instead of cards: "Site access", composer, runs, each opened by a rule with a mono label. Composer: target line, square textarea, segmented mode selector (shared hairlines, active cell inverted to surface-2 with accent top bar), full-width primary "Run". "Apply to the job on this page" is a secondary outline row. Run cards: ruled sections with status badge, title, timeline on a hairline spine. "Needs you" card: 2px accent left bar, numbered choices as ruled rows. Disclosures are ruled rows with mono counts. Footer: ruled, mono status note, "Open workspace" link.

### Live agent dock (global, every view)
A square "Agent" field in the top bar: marker + label + mono state (`IDLE`, `2 RUNNING`, `1 NEEDS YOU`; accent border when a prompt waits). Opens a 400px right dock, ruled left edge, solid background; it opens automatically when a new prompt arrives. At 1200px and wider the content column makes room instead of being covered, and in Chat the dock takes the auto context rail's place. Order inside: pending prompts first (2px accent bar, markdown prompt, numbered choices as ruled rows, free-text field, Approve/Deny or Done), then active runs (status badge, mono step count, Stop, title, last 6 humanized steps on a hairline spine with square markers), then "Recently finished" (last 3, collapsed, result as markdown).
