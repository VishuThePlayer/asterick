# UI direction for what is left (2026-12-13)

> **Status (2026-12-13, second pass).** Done, one commit each, `tsc` and `vite build` clean, all 17 routes load with no console error (dark; Posts also light; Today also reduced motion): 15 Meter bug (and the Skills workaround removed); 1 stat figures; 2 the breakdown headings; 3 jump nav; 4 Story history; 5 Old drafts (with the `.sg-item` fix); 6 the ship-log button; 7 Projects; 8 the Setup rail (Voice and rules looked at in light); 9 dialog and sheet; 10 the shortcut sheet (Ctrl Enter, Alt T added); 12 Job Manager Profile; 14 the first two Today leftovers. Job Manager and Settings tables checked by screenshot: no regression. **Still open:** 11 the loading hand-over (`SkeletonList loading`) and the tooltip look; 13 `ContextPanel` timings and focus return, `FeedRow` → `DecisionItem`; the run log, pasted-link results, live posts, the sent-reply receipt and the amber On X rows were not seen with data (the fixture has no runs, links, live posts or unseen posts); the run log now draws with the kit `StepLog`, so the removed `.step` rules do not reach it.

For the agent that implements the rest. The design lead stopped here on the owner's word; everything below is decided, and each piece names the library code to take. Read `ui-components.md` first (its top part, and entries 1 to 3 of Today as the standard), then one section of this file at a time.

## Ground rules (short)

- Branch `xpr/ui2`. One commit per component: `ui(<tab>): <what it is now>, on <library piece>`. Add an entry to `ui-components.md` under the tab's heading (Job, Seen first, Space, Colour, States, Motion, Library, Kept).
- Library code lives in `ui/src/kit/<source>/`, each file headed by source, licence, **Kept**, **Changed**. Rename library tokens to ours as you paste (table in `%TEMP%\xpr-work\BRIEF.md`, section "How code is taken"). Sources are on disk in `%TEMP%\xpr-libs\` (read only, never run).
- Ink at three strengths (`--text`, `--text-2`, `--text-3`; `--text-3` is the floor for text, 4.6:1). Green = on and working, amber = needs you, red = failed. One filled (ink) button per region. A group is space and a hairline; a card only for a thing that waits for a decision. No uppercase labels, no chips, no new hue.
- Every control, link and key stays reachable. Do not edit Rust, `ui/src/api.ts` shapes, `ui/src/x/pilot.ts`.
- Check: `npx tsc --noEmit`, `npx vite build`, then one screenshot per finished component in dark and light: `cd %TEMP%\xpr-work && node fixture2.mjs C:/coding/asterick-xpr-ui2/web/dist 8797 new` (GET-only fixture; never write to 8790) and `PORT=8797 node shot.mjs '[{"path":"/x/posts","name":"posts-stats","sel":".an-stats","pad":16}]'`.
- Line endings are mixed in this repo: use the Edit tool, or `%TEMP%\xpr-work\ed.py`; if `git diff --stat` shows a whole file changed, run `python %TEMP%\xpr-work\eol2.py HEAD`.
- `ui/node_modules` was deleted at the end of this pass: run `npm install` in `ui/` first.

## Done and verified

Merged on `xpr/ui2`; `tsc` and `vite build` clean; every route loads through the fixture with no console error (16 routes, dark, Today also light).

| Tab | Done (one commit each) | Seen by screenshot |
|---|---|---|
| Foundation | Tailwind v4 as a guest on our tokens; `--text-2`/`--text-3` raised to pass AA; `kit/` | whole app unchanged when added |
| Today | 1 header readout + Stop, 2 mode switch + day meter, 3 story card, 4 reply approval card, 5 fresh-post row, 6 paste-a-link, 7 On X now; candidates fold | dark and light, main states; keys and reduced motion checked by script |
| Posts | 1 scheduled list, 2 log rows and steps, 3 views chart (EvilCharts), 4 sortable tables (`ui/DataTable`) | 1 to 3 dark and light; 4 once, dark |
| Setup | 1 limits form with inline 422, 2 accounts and searches, 3 voice and rules | 1 and 2 dark and light; 3 one dark shot |
| Shell | sidebar and rail, command palette, toast stack, empty and loading, route tabs, tooltip | all but the tooltip |
| Chat | tool calls, thread, wait line, composer, empty chat | 1 to 4 dark and light; 5 dark |
| Rest | Projects, Skills, Settings, Jobs › Queue, Jobs and Tracker, Runs | each in at least one theme |

Kit in place (use, do not rewrite): `kit/arc/` ActionButton, SegmentedControl, Meter (+ `Ticker`), Accordion, ScoreRing, Gauge, Progress, Timeline, SortableTable, ExpandableText, Switch, NumberField, Checkbox, TagInput, InlineEdit, OtpInput, PasswordField, Popover, Alert, TreeView, StepLog, ToastStack, CommandPalette, ChatThread, ChatComposer, Selection (the gliding highlight); `kit/affect/` DraftCard, DecisionInbox (`DecisionRow`, `DecisionItem`), ToolCall, ThinkingLoader, MessageActions, CodeBlock, FormField, Kbd; `kit/transitions/` TextSwap, StreamingText, `transitions.css` (text swap, error shake, badge, skeleton reveal, tabs sliding, tooltip, checkbox check, streaming text); `kit/evil/` BarChart; `kit/board/` SidebarRail; `kit/kobra/` Conversation, ThemeIcon.

---

## 1. Posts › stat figures (`ui/src/x/posts/Numbers.tsx`, `.an-stats`, `Stat`, `Delta`)

- **Direction.** Four headline figures in one row, no boxes and no rules between them: label above in `--t-meta` `--text-3`, the figure in `--t-stat` (24/28, 500, tabular, -0.02em), one line under it for the change in `--t-caption` `--text-2`. The direction of a change is an arrow shape (▲ ▼) and words ("up 12% on 4 weeks"), never green or red; amber only when `data.reach.fell`. Followers gets a 28 px sparkline of the weekly totals at the right of its figure: 1.5 px ink stroke, no fill, a 3 px dot on the last point. A change that cannot be computed prints nothing. Loading: four `Skeleton` blocks 24 px high under real labels.
- **Motion.** The figure rolls to a new value (digit wheels); the sparkline draws once when seen. Both still under reduced motion.
- **Library.** Arc `metric-card`, `animated-counter`, `sparkline`: `%TEMP%\xpr-libs\uiarc\registry\components\{metric-card,animated-counter,sparkline}\`. Take them into `kit/arc/MetricCard.tsx` and `kit/arc/Sparkline.tsx`. For integers reuse `Ticker` from `kit/arc/Meter.tsx`; for compact values ("32K", "0.2%") take Arc's animated-counter, which rolls a formatted string.

```tsx
<dl className="an-stats">
  <Metric label="Median views, 7 days" value={data.reach.median_7d} format={(n) => count(Math.round(n))}
          change={<Delta now={data.reach.median_7d} before={data.reach.baseline} label="4 weeks" />} />
  <Metric label="Followers" value={latest.total} format={count}
          series={followers.map((week) => week.total)} change={lastWeek === null ? null : `${signed(lastWeek)} last week`} />
</dl>
// Metric: <div className="metric"><dt>{label}</dt><dd><AnimatedCounter value={format(value)} />{series && <Sparkline points={series} />}</dd>{change && <p className="metric-change">{change}</p>}</div>
```
```css
.an-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: var(--s-5) var(--s-6); margin: 0; }
.metric { display: grid; gap: 2px; min-width: 0; }
.metric dt { color: var(--text-3); font: var(--t-meta); }
.metric dd { display: flex; align-items: flex-end; gap: var(--s-3); margin: 0; font: var(--t-stat); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.metric-change { color: var(--text-2); font: var(--t-caption); }
.metric .sparkline { width: 72px; height: 28px; color: var(--text-2); }
```

## 2. Posts › tables, small fixes (`Numbers.tsx`, `x.css` `.an-block`)

The breakdown's small headings are too heavy: set them to `font: var(--t-ui); font-weight: 500; color: var(--text)` (not the serif section face). Check the note under "Follows gained" (`.an-note`) reads as one `--t-meta` line under its table. Look once at Job Manager › Jobs, Tracker and Settings' quota tables: they use `ui/DataTable`, whose engine changed.

## 3. Posts › jump nav (`ui/src/x/JumpNav.tsx`, `.jump-nav`)

- **Direction.** Plain words in `--t-caption`, 16 px apart, counts as bare numbers in `--text-3`. Sticky at the top of the scrolling page on the page ground (`position: sticky; top: 0; background: var(--bg); z-index: 2`, 8 px above and below). The section in view is ink with a 1 px underline that slides to it; the rest are `--text-2`. No pills.
- **Library.** transitions.dev "Tabs sliding", already in `kit/transitions/transitions.css` (`.t-tabs`, `.t-tab`, `.t-tabs-pill`) and already driven in `ui/src/ui/Tabs.tsx`: copy how `Tabs.tsx` writes the active item's `offsetLeft`/`offsetWidth` onto the indicator.

```tsx
const [active, setActive] = useState(items[0]?.id);
useEffect(() => {
  const root = document.querySelector(".scroll");
  const seen = new IntersectionObserver((entries) => {
    const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (top) setActive(top.target.id);
  }, { root, rootMargin: "-10% 0px -70% 0px" });
  items.forEach((item) => { const el = document.getElementById(item.id); if (el) seen.observe(el); });
  return () => seen.disconnect();
}, [items]);
<nav className="jump-nav t-tabs" aria-label={label}>
  {items.map((item) => <a key={item.id} className="t-tab" href={`#${item.id}`} aria-current={item.id === active ? "location" : undefined} onClick={go}>{item.label}{item.note !== undefined && <span>{item.note}</span>}</a>)}
  <span ref={pill} className="t-tabs-pill" aria-hidden="true" />
</nav>
```
Keep `go()` as it is (it scrolls and moves the focus).

## 4. Posts › Story history (`ui/src/x/bip/History.tsx`)

- **Direction.** A timeline by day, like the Log above it, so the page has one way of listing the past. A row: the mark (tick = posted, square = waits, ring = nothing posted), the story title in `--t-ui`, at the end the views (tabular, right) and the time. A row opens to the existing `StoryCard` (already rebuilt; pass it as the event's body). The posted-only list above it keeps its thumbnails as 72 by 48 `Thumb`s at the row's end. The filter stays the `SegmentedControl` it is.
- **Library.** `kit/arc/Timeline.tsx` (Arc timeline, MIT). `ui/src/x/posts/Log.tsx` is the worked example of turning rows into `Timeline` events with an expandable body: follow it exactly (same `--timeline-row`, same tally line per day).

## 5. Posts › Old drafts (`ui/src/x/Posts.tsx`, `ui/src/x/DraftItem.tsx`, `DraftExtras.tsx`, `MadeExtras.tsx`)

- **Direction.** One accordion row "Old drafts" with the count as its figure and "N expired" in the title when there are any; closed by default. Inside, drafts two across at most. Bug to fix first: the grid overlaps; `.sg-item` needs `grid-template-columns: minmax(0, 1fr)`. Each draft becomes the same card as a reply on Today: record line (kind, when; "expired" in amber at the far end), the words in serif edited in place, the tools row (Edit, pictures), the last row with Discard (ghost) and Post (ink). Everything `DraftExtras` and `MadeExtras` show goes under the last row as `below`.
- **Library.** `kit/arc/Accordion.tsx` and `kit/affect/DraftCard.tsx` (affectUI Email Draft). `ui/src/x/today/ReadyReply.tsx` is the worked example of `DraftCard` (variants, tools, phases, receipt, focus and keys).

```tsx
<Accordion label="Old drafts" items={[{ id: "old", title: expired ? `Old drafts, ${expired} expired` : "Old drafts", meta: drafts.length,
  content: <ul className="sg-grid">{drafts.map((draft) => <li key={draft.id}><DraftItem draft={draft} /></li>)}</ul> }]} />
```

## 6. Posts › "Make today's ship log" (`ui/src/x/ShipLogPanel.tsx`)

`kit/arc/ActionButton`: `label="Make today's ship log"`, `pendingLabel="Reading today's commits"`, `successLabel="Story below"`, `variant="secondary"`, `onAction={() => run.mutateAsync()}`; errors keep going to the toast. It sits at the right end of the Story history section head, not on a line of its own.

## 7. Setup › Projects (`ui/src/x/bip/Projects.tsx`, rules in `ui/src/x/setup/setup.css`)

- **Direction.** A table in the conventions of the accounts table beside it (read `x/setup/AccountsSection.tsx` and `setup.css` and match them): 32 px header row in `--t-meta` `--text-3`, 40 px ruled rows. Columns: Project (name 500, the repo after it in `--text-3`), Last work (relative time, right), May post (the switch, right, under one heading; no label per row). A project that is not active says its status as a word after the name. Paused repos stay behind the existing fold ("N paused repos"), as rows of the same table when open. "Sync GitHub now" is an `ActionButton` at the right of the section head ("Syncing", "Synced"). Empty: one sentence and that button.
- **Library.** `ui/Switch` (Arc switch is its engine), `ui/Fold`, `kit/arc/ActionButton`.

```tsx
<table className="data-table setup-table" aria-label="Projects">
  <thead><tr><th>Project</th><th className="num">Last work</th><th className="num">May post</th></tr></thead>
  <tbody>{shown.map((project) => (
    <tr key={project.id} data-inactive={project.status !== "active" || undefined}>
      <td className="grow"><strong>{project.name}</strong> <span className="setup-repo">{project.repo}</span></td>
      <td className="num">{project.last_commit_at ? relativeTime(project.last_commit_at) : "–"}</td>
      <td className="num"><Switch checked={project.may_post} label={`${project.name} may post`} onChange={(may_post) => change.mutate({ id: project.id, may_post })} /></td>
    </tr>))}</tbody>
</table>
```
(Field names: check `BipProject` in `api.ts`.)

## 8. Setup › the frame (`ui/src/x/Setup.tsx`, `.setup`, `.setup-rail`)

The rail of four sections gets the same gliding highlight as Settings' section list: reuse `kit/arc/Selection.tsx` exactly as `ui/src/screens/Settings.tsx` does (`{section.hash === current && <Selection layoutId={fill} />}` inside the link, the link `position: relative`, the label above the fill). 32 px rows, `--t-ui`, the current one in ink, the rest `--text-2`; the rail is sticky; under 900 px it becomes a `SegmentedControl` across the top. Then look at Voice and rules by eye (never checked in light or with a rule being edited): `x/setup/VoiceRulesSection.tsx`, `RuleRow.tsx`, `VoiceCorpus.tsx`, and Never mention in Settings.

## 9. Shell › dialog and sheet (`ui/src/ui/Modal.tsx`, `Dialog.tsx`, `Sheet.tsx`, rules in `ui/ui.css`)

- **Direction.** Today they open with an older 250 ms slide and close with no exit. Dialog: opens from scale 0.96 and opacity 0 in 250 ms, closes to the same in 150 ms, on the shared curve; the scrim fades with it. Sheet: slides its own width in 250 ms and out in 150 ms. Focus returns to what opened it. Props do not change.
- **Library.** transitions.dev "Modal": `%TEMP%\xpr-libs\transitions\cli\free\modal.md`. Append the recipe to `kit/transitions/transitions.css` and drive it from `Modal.tsx`: the native `<dialog>` must stay open for the 150 ms of `is-closing`, then `close()`.

```tsx
useEffect(() => {
  const element = dialog.current;
  if (!element) return;
  if (open && !element.open) { element.showModal(); requestAnimationFrame(() => element.classList.add("is-open")); }
  else if (!open && element.open) {
    element.classList.replace("is-open", "is-closing");
    const done = window.setTimeout(() => { element.classList.remove("is-closing"); element.close(); }, reduced ? 0 : 150);
    return () => window.clearTimeout(done);
  }
}, [open]);
// keep rendering children while closing: {(open || closing) && children}
```
```css
:root { --modal-open-dur: var(--dur-enter); --modal-close-dur: var(--dur-exit); --modal-scale: 0.96; }
.t-modal { transform: scale(var(--modal-scale)); opacity: 0; transition: transform var(--modal-open-dur) var(--ease-out), opacity var(--modal-open-dur) var(--ease-out); }
.t-modal.is-open { transform: scale(1); opacity: 1; }
.t-modal.is-closing { transform: scale(var(--modal-scale)); opacity: 0; transition-duration: var(--modal-close-dur); }
.t-modal::backdrop { opacity: 0; transition: opacity var(--modal-open-dur) var(--ease-out); }
.t-modal.is-open::backdrop { opacity: 1; }
.sheet-right.t-modal { transform: translateX(100%); opacity: 1; } .sheet-right.t-modal.is-open { transform: none; }
@media (prefers-reduced-motion: reduce) { .t-modal, .t-modal::backdrop { transition: none !important; } }
```
Remove the old `@starting-style` and `translate` rules of `.dialog` and `.sheet` in `ui.css` when this lands.

## 10. Shell › shortcut sheet (`ui/src/shell/ShortcutSheet.tsx`)

Keys drawn with `kit/affect/Kbd` (`<Kbd keys={["Ctrl", "K"]} />`), right-aligned in a fixed column so the labels form one left edge. Group titles in `--t-ui` 500 sans (no mono, no uppercase), 24 px between groups, rows 32 px with no rules. Add the two keys the shell gained: Ctrl Enter in the palette, Alt T for the toast stack. The reply card's two lines were already corrected (Ctrl Enter sends while editing; Esc leaves the editor).

```tsx
<section key={group.title}><h3 className="keys-title">{group.title}</h3>
  <dl className="keys">{group.rows.map((row) => <div key={row.label}><dt>{row.label}</dt><dd><Kbd keys={row.keys} /></dd></div>)}</dl></section>
```
```css
.keys > div { display: flex; align-items: center; justify-content: space-between; gap: var(--s-4); min-height: 32px; }
.keys dt { color: var(--text-2); font: var(--t-ui); } .keys dd { margin: 0; flex: none; }
.keys-title { margin: var(--s-5) 0 var(--s-1); font: var(--t-ui); font-weight: 500; }
```

## 11. Shell › loading hand-over on the pages

`ui/Skeleton`'s `SkeletonList` now takes `loading` and children and cross-fades to them (transitions.dev skeleton reveal). Pages still mount the skeleton and the content separately. Change each `{query.isLoading && <SkeletonList … />}` followed by the content into `<SkeletonList rows={…} height={…} loading={query.isLoading}>{content}</SkeletonList>`: `x/today/RepliesSection.tsx`, `x/today/BuildInPublicSection.tsx`, `x/Posts.tsx`, `x/setup/*`, `projects/ProjectsPage.tsx`, `skills/SkillsPage.tsx`, `jobs/*Page.tsx`. One commit. Also look at the tooltip once (its timings were never seen in a browser).

## 12. Job Manager › Profile (`ui/src/jobs/ProfilePage.tsx`, `ProfileEditor.tsx`)

- **Direction.** One reading column (45 rem). Top: the resume as one row (file mark, name, "read 3 days ago", Replace at the end) that is also a drop target: on drag-over the row gets a dashed `--text-3` outline and the words "Drop to replace"; no big dashed box at rest. Then the details as a settings table like Setup's limits form (label left, field right, 40 px rows, hairlines, the hint under the label): read `x/setup/AutomationSection.tsx` and reuse its row classes. Saved answers: each question a row that opens to its answer, edited in place. Save is one `ActionButton` ("Save", "Saving", "Saved") at the foot, disabled until something changed. Then "What the agent knows" (experience read from the resume) as quiet prose in `--text-2`.
- **Library.** Arc `file-dropzone`: `%TEMP%\xpr-libs\uiarc\registry\components\file-dropzone\` into `kit/arc/FileDropzone.tsx` (keep its drag state machine and keyboard path, drop its large empty box); `kit/arc/InlineEdit.tsx`; `kit/affect/FormField.tsx`; `kit/arc/ActionButton.tsx`; `kit/arc/Accordion.tsx` for the saved answers.

## 13. Job panel leftovers (`ui/src/ui/ContextPanel.tsx`, `FeedRow.tsx`, `Chip.tsx`)

Used as they were. `ContextPanel`: give its open and close the panel timings (250 in, 150 out, already in tokens) and return focus to the row that opened it. `FeedRow`: where it lists things that wait for an answer, replace it with `DecisionItem` from `kit/affect/DecisionInbox.tsx` (see `x/OnX.tsx`). `Chip` stays a plain word.

## 14. Today leftovers (small)

- The folds inside an opened fresh-post row ("What the writer saw in the pictures", "How this was made": `Seen` and `Work` in `ui/src/x/ReplyItem.tsx`) are still `<details>`; move both into one `kit/arc/Accordion` (content as a function of `open`, so the steps still load only when asked: `StoryCard.tsx` does this for "How this was made").
- Pasted-link results (`LinkResult` in `x/today/PasteLink.tsx`) and "Your live posts" (`x/LivePosts.tsx`) still use the older `.sg-item` blocks. Results: one `DraftCard` per post with its options as variants and "Reply on X" as the ink button. Live posts: `DecisionItem` rows (title = the first line, note = "12 min · 340 views · 3 replies", action = Open on X), with "Refresh numbers" as an `ActionButton` in the sub-head.
- The receipt of a sent reply and the amber "needs you" rows of On X now were built from the code and never seen with real data; look at them once when a real send or an unseen post exists.

## 15. One kit bug

`kit/arc/Meter.tsx` can draw an empty bar on first mount (seen in Skills and in Settings' xAI meter; Today re-renders, so it shows there). The segment transforms are computed before the track width is known and are not recomputed when it arrives. Fix in `Meter`: set the measured width one frame after mount as well (`requestAnimationFrame(() => width.set(node.clientWidth))` inside the layout effect, cancelled on cleanup), check on `/skills` with a hard reload, then remove the workaround in `skills/SkillsPage.tsx`.

## Not taken, and why

- **bencho.dev**: its free blocks are MIT, but the code pane is behind a free sign-up, which was not made. Wanted from it: Context meter, Confirm send, Rolling counter.
- **horizonx.so**: paid; nothing copied.
- **libraries.dev** (`border-beam`, `thinking-orbs`): not added; the app keeps its one thinking beam.
- **beUI**: nothing taken; its agent pieces duplicate what affectUI and Arc gave with less code.
- **Kobra toast, command-menu**: need Base UI and kmenu; Arc's equivalents were taken instead. Kobra's conversation bubble and theme icon are in.
