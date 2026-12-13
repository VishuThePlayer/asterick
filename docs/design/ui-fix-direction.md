# UI fix direction (2026-12-13)

For the agent that implements. Source: the owner's screenshot, `ui-inspection.md` (issues 1 to 24), and a read-only probe of the live app. Tasks are ordered by impact. Paths are under `ui/src/`; line numbers are `main` at `25bafaa`. One commit per task. After each: `npx tsc --noEmit`, `npx vite build`, one screenshot (GET only; abort every non-GET in puppeteer, as `%TEMP%\xpr-work\probe.mjs` does).

Motion tokens used below, all existing: `--ease-out` = `cubic-bezier(0.22, 1, 0.36, 1)`; `--dur-fast` 120 ms, `--dur-exit` 150 ms, `--dur-enter` 250 ms, `--dur-resize` 300 ms, `--dur-toast` 350 ms, `--dur-stagger` 40 ms. In `motion`: `enter`, `exit`, `resize`, `cardItem`, `pageIn` from `ui/motion.ts`; springs `motionTokens.spring.smooth` (0.4 s, no bounce) and `.morph` (0.42 s) from `kit/arc/motion-tokens.ts`. Every animation below must stop under `prefers-reduced-motion` (the global rule at the end of `styles.css` covers CSS; pass `useReducedMotion()` to `motion` props).

## U1. The shell itself scrolls: header and sidebar slide off (issues 1, 2)

**Reproduced.** Not a stale bundle. `probe.mjs` on the live app, `/x/posts`, real data:

| Viewport (CSS px) | `.shell` client / scroll height | After one click on the jump nav ("Old drafts") |
|---|---|---|
| 1899 x 915 (100%) | 915 / 1145 | `.shell.scrollTop` 230: header at y -230..-126, sidebar -230..685 |
| 1726 x 832 (110%) | 832 / 1145 | scrollTop 313: sidebar ends at y 519 |
| 1519 x 732 (125%) | 732 / 1145 | scrollTop 413 |

`/x` (Today) has the same fault (915 / 1455). Sonnet missed it because it only scrolled `.scroll`; the fault needs `scrollIntoView` or a focus move.

**Cause.** Visually hidden elements are `position: absolute` with no offsets (`.sr-only` `styles.css:186`, `.metric-sr` `x/x.css:188`, the kit's `.visuallyHidden`/`.srOnly`). Inside `.scroll` their containing block is `.main` (`shell/shell.css:3`, `position: relative`), because `.scroll` is not positioned. So they do not scroll with the page: they sit at their static offset, up to 540 px below the fold, and make `.shell` overflow. `.shell` is `overflow: hidden` (`shell.css:2`), which still scrolls by script. `JumpNav` calls `section.scrollIntoView()` (`x/JumpNav.tsx:63`), which scrolls every scrollable ancestor, so the whole shell moves up by the overflow: the header and the top of the sidebar leave, the sidebar's panel ends early, and the page ground shows under it. Tab-focusing such an element does the same.

**Fix, all three:**
1. `styles.css:113`: `.scroll { position: relative; }`. The hidden elements now scroll with their content. (Also every other scroller that holds content: `.context-panel-body`, `.modal-body`, the chat thread's scroller.)
2. `shell/shell.css:2-3`: `.shell { overflow: clip; }` and `.main { overflow: clip; }` (`clip` cannot be scrolled by script; keep `hidden` as the line before it for old engines). Add `html, body { height: 100%; overflow: hidden; }` in the `base` layer of `styles.css`.
3. `x/JumpNav.tsx:58-65`: scroll the scroller only.
```ts
const scroller = section.closest<HTMLElement>(".scroll");
const top = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 44; // the sticky nav
scroller.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
section.focus({ preventScroll: true });
```
Same for `kit/arc/ExpandableText.tsx:140`; `kit/arc/CommandPalette.tsx:209` uses `block: "nearest"` inside its own list and may stay.

**Verify.** `node probe.mjs` must print `shell: H/H top=0` before and after the jump at all three sizes, header `0..104`, sidebar `0..H`. Then one screenshot of `/x/posts` at 1519 x 732, `deviceScaleFactor` 1.25, after clicking "Old drafts".

## U2. One left edge, one width, and wide screens used (issues 3, 12, 13, 15, 16)

Today the title sits at x=280 and the content column is centred 298 px further in; X uses 1056 px, Jobs 720 and 1012. Decision:

- **One left edge.** Header and content share `--page-x: var(--s-6)` (32 px). Content is left-anchored, not centred. `.workspace-header` (`shell.css:68`) and `.column` (`styles.css:114`) both use `padding-inline: var(--page-x)`; `.column` drops `margin: 0 auto`. `.stat-strip` (`ui/ui.css:135`) takes the same inline padding.
- **One width.** `--page: 72rem` for every workspace page (X, Jobs, Projects, Skills, Settings); the header's inner row is capped to the same width so the pill and Stop end where the content ends. `--col-wide` goes; `--col` (45 rem) stays only for prose: the chat thread and composer (still centred: a conversation is the one centred page), a skill's body, the profile form.
- **Wide screens.** `.main { container-type: inline-size; }`. From 1500 px of main width a page may give its secondary content a second column instead of leaving a gutter: `--page: 100rem`, grid `minmax(0, 1fr) 22rem`, gap 48 px, the aside sticky. Today: aside = "On X now", paste-a-link, "What could be posted today". Posts: aside = Scheduled on X and the stat figures; the jump nav stays above the main column. Jobs › Queue: aside = what needs you and the strip's figures. Tables (Jobs, Tracker, the post table) and Setup simply take the wider page. Below 1500 px the aside falls under the main column in its present order.
- `styles.css:113`: `scrollbar-gutter: stable` (not `both-edges`).
- Projects and Skills get `WorkspaceHeader` (title only, no tabs) so every page has the same chrome and the title stays (issue 15). Jobs tabs: give `.jobs-page` `min-height: 100%` and set each empty state in the body ink at the column's top-left, so tabs stop changing height (13).

```css
:root { --page-x: var(--s-6); --page: 72rem; --aside: 22rem; }
.main { container-type: inline-size; }
.workspace-header { padding: var(--s-5) var(--page-x) 0; }
.workspace-header > * { max-width: var(--page); }
.column { max-width: calc(var(--col) + 2 * var(--page-x)); margin: 0; padding: var(--s-6) var(--page-x) var(--s-7); }
.column.wide { max-width: calc(var(--page) + 2 * var(--page-x)); }
.chat-page .column { margin-inline: auto; }
@container (min-width: 1500px) {
  :root { --page: 100rem; }
  .page-split { display: grid; grid-template-columns: minmax(0, 1fr) var(--aside); gap: var(--s-7); align-items: start; }
  .page-aside { position: sticky; top: var(--s-5); display: grid; gap: var(--s-6); }
}
```
In `x/Today.tsx`: `<div className="x-page page-split"><div className="x-page">{bip}{replies}</div><aside className="page-aside">{onX}{paste}{candidates}</aside></div>` (move `PasteLink` and `Candidates` out of their sections by props, not by copying).

**Verify.** `/x`, `/x/posts`, `/jobs`, `/projects` at 1899 x 915: the title's left edge, the tabs, the first heading and the first row share one x (measure `getBoundingClientRect().left`, all equal). One screenshot of `/x` at 1899 and one at 1280.

## U3. "Model is not connected", said where he acts (issue 4)

- `shell/useModelDown.ts`: export the same reading the sidebar's service line uses (`shell/Sidebar.tsx:150-198`); no new poll.
- Chat (`chat/ChatPage.tsx`, `Composer.tsx:13`): the composer is disabled with the placeholder "The model is not connected", and one line above it: "The model is not connected, so nothing can be written. See System" (link to `/settings#system`), amber, with the diamond mark.
- X: what needs the writer is refused with the reason, not silently: "Write options", "Write again", "Draft a quote" (`x/ReplyItem.tsx`), the story's Retry and per-version rewrite (`x/bip/StoryCard.tsx`), "Suggest replies" (`x/today/PasteLink.tsx`), "Make today's ship log". Use `aria-disabled="true"` plus `title`, not `disabled`, so the reason shows on hover and focus; the click handler returns early. Send, Approve and schedule, Dismiss and Hold stay live: they need no model.
- One line under the Replies head and under the Build in public head while it is down (`ui/AgentCard.tsx` `alert` slot): "The model is not connected: nothing new is written. What is ready can still be sent."
```tsx
const modelDown = useModelDown();
<Button size="sm" aria-disabled={modelDown || undefined} title={modelDown ? "The model is not connected: nothing can be written" : undefined}
        onClick={() => { if (modelDown) return; setChosen(true); write.mutate(); }}>Write options</Button>
```
```css
.btn[aria-disabled="true"] { opacity: 0.45; cursor: default; }
.model-down { display: flex; align-items: center; gap: var(--s-2); color: var(--attention); font: var(--t-caption); animation: notice-in var(--dur-enter) var(--ease-out); }
@keyframes notice-in { from { opacity: 0; translate: 0 -4px; } }
```
**Verify.** With the model stopped (it is now): `/` shows the line and a disabled composer; `/x` shows the head line and a reason on "Write options". One screenshot of each.

## U4. /settings stuck on "Connecting…" (issue 5)

`App.tsx:39` renders a bare paragraph while `session.isPending`, with no way out. First find why only `/settings` hung for the inspector (is `api.authSession` a GET? does a Settings query fire before the session resolves?). Then: draw the shell's skeleton instead of the paragraph (sidebar block plus three `Skeleton` lines); after 4 s say "Still connecting to Asterick" with a "Try again" button (`session.refetch()`); on `session.isError` say the error with the same button. Never leave a state without a control.
**Verify.** Throttle `/api/auth/session` in puppeteer (delay 6 s, then abort): screenshot at 5 s shows the sentence and the button.

## U5. Phone: header height and overflow (issues 6, 7, 8, 9)

- **Header 190 px of 844.** Under 640 px (`x/x.css:349-353`): the title row keeps only the title and Stop (icon-only, 32 px, `aria-label`); the readout moves into the tab row's right end as three marks without words (shape plus `title`), "Dry run" stays as its tag; `.workspace-header` padding 12 px. Target 96 px or less.
- **Tabs and jump nav clip with no cue** (`ui/ui.css:94`, `x/x.css:297`): Arc's edge fades, already written in `kit/arc/SegmentedControl.tsx` (the `data-fade-start`/`data-fade-end` layout effect and the mask in `segmented-control.module.css`); lift that effect into `ui/useEdgeFade.ts` and use it on `.tabs`, `.jump-nav`, `.stat-strip` and `.table-wrap`.
- **Jobs strip overflows** (`ui/ui.css:135`): it already scrolls; with the fade it reads as scrolling. Remove the fixed inline padding in favour of `--page-x` (12 px on phones).
- **Tables** (`.table-wrap`): same fade; first column `position: sticky; left: 0; background: var(--bg)`.
**Verify.** 390 x 844: `/x/posts` header height <= 96; `document.documentElement.scrollWidth === 390` on `/jobs`, `/x/posts`. One screenshot of each.

## U6. Sticky things touch the header; add the scroll shadow (issue 11)

The shade belongs to the scroller, so no page wires it: `components/ScrollPage.tsx` sets `data-scrolled` on `.scroll` when `scrollTop > 4` (one passive listener).
```css
:root { --scroll-shade: rgb(0 0 0 / 0.07); } .dark { --scroll-shade: rgb(0 0 0 / 0.4); }
.scroll::before { content: ""; position: sticky; top: 0; z-index: 4; display: block; height: 12px; margin-bottom: -12px;
  background: linear-gradient(var(--scroll-shade), transparent); opacity: 0; pointer-events: none; transition: opacity var(--dur-exit) var(--ease-out); }
.scroll[data-scrolled]::before { opacity: 1; }
```
Sticky children sit under it with their own ground and room: `.jump-nav` and `.setup-rail` (`x/x.css:297`, `:340`) get `top: 0; padding-top: var(--s-3); background: var(--bg)`, and `.jump-nav ~ .x-section { scroll-margin-top: 56px; }`. The header's own hairline stays.
**Verify.** `/x/setup#accounts` scrolled to the bottom at 1899: no row is cut by the header line; the shade is visible. One screenshot.

## U7. Smaller layout faults (issues 10, 14)

- **Link past the column** on `/x/posts` at 1440 and 1280: the scheduled row's actions (`x/posts/Scheduled.tsx`, `.sched-row`) need `minmax(0, 1fr)` on the text column and `flex-wrap: wrap` on the actions.
- **Empty chat**: centre the greeting and composer in the pane (`styles.css:136`: `padding-bottom: 0`, keep `justify-content: center`), and reserve the line above the composer for U3's notice so it never shifts.

## U8. Animation: the set

Only these. Nothing loops, nothing bounces, nothing moves more than 8 px.

| What | Where | Motion |
|---|---|---|
| Tab change inside a workspace | `x/XLayout.tsx`, `jobs/JobsLayout.tsx` around `<Outlet />` | new page fades in over `--dur-enter` with a 4 px rise (`pageIn`); no exit, so a tab never waits |
| List enter, exit, reorder | ready replies (`x/today/RepliesSection.tsx`), queue cards (`jobs/QueuePage.tsx`), log rows on first load | `AnimatePresence` + `layout`: enter `cardItem.shown` (250 ms, 8 px), exit 150 ms to 0.97 scale, siblings close up on `spring.smooth`; first load staggers 40 ms per row, capped at 8 rows |
| Reorder of fresh rows | `kit/affect/DecisionInbox.tsx` `DecisionList` | `motion.li layout="position"` with `spring.smooth`; the order already changes only once a minute |
| Card expand | accordion, fresh row, log row | already built (springs, grid rows). Add nothing; make sure `Fold` (`ui/Fold.tsx`) users pass through `ExpandableText`'s scroll fix from U1 |
| Toast | `kit/arc/ToastStack.tsx` | keep Arc's stack; enter 350 ms from 16 px below at 0.97 with 2 px blur, exit 250 ms (transitions.dev "Toast": `%TEMP%\xpr-libs\transitions\cli\free\toast.md`; check what the stack does now before changing it) |
| Sticky header shade | U6 | 150 ms opacity |
| Skeleton to content | every page that loads | `SkeletonList loading={query.isLoading}` wrapping the content (transitions.dev skeleton reveal, 400 ms cross-fade, already in `ui/Skeleton.tsx`); replace each `{isLoading && <SkeletonList/>}` pair |
| Send succeeded | reply card (`kit/affect/DraftCard.tsx` receipt), story "Approve and schedule", queue Apply | the button goes pending, then a drawn tick (`DrawnCheck` from `kit/arc/ActionButton.tsx`, 240 ms), then the card folds to its one-line receipt (360 ms) and leaves with the list exit after 1.1 s |
| Model-down line | U3 | 250 ms fade with a 4 px drop |

```tsx
// tab change (XLayout, JobsLayout)
const { pathname } = useLocation(); const reduced = useReducedMotion();
<motion.div key={pathname} className="tab-page" variants={pageIn} initial={reduced ? false : "hidden"} animate="shown"><Outlet /></motion.div>

// list enter / exit / reorder
<ul className="ready-grid"><AnimatePresence initial={false}>
  {ready.map((post, i) => (
    <motion.li key={post.id} layout={reduced ? false : "position"} variants={cardItem} initial="hidden" animate="shown" exit="gone"
               transition={{ layout: motionTokens.spring.smooth, delay: firstLoad ? Math.min(i, 8) * DUR.stagger : 0 }}>…</motion.li>))}
</AnimatePresence></ul>

// send success on a button that is not yet an ActionButton
<ActionButton variant="primary" size="sm" icon={Send} label="Send" pendingLabel="Sending" successLabel="Sent" resetAfterMs={0} onAction={() => send.mutateAsync(body)} />
```
`.tab-page { flex: 1; min-height: 0; display: flex; flex-direction: column; }` so the scroller inside keeps its height.
**Verify.** Screenshots cannot show motion: record three frames (0, 120, 400 ms) after a tab click and after a Dismiss, and run once with `emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])` to confirm the end states are identical with no intermediate frame.

## U9. Low issues, one line each (17 to 23)

17: `--text-3` was raised to 4.8:1 on `xpr/ui2`; confirm the live bundle has `rgb(27 26 23 / 0.62)` and use `--text-2` for anything on a `--hover` ground. 18: disabled controls get `opacity: 0.45` and `cursor: default`, loading ones keep full ink with a spinner. 19: reserve the "Working on" row's height in the sidebar footer so Settings does not move. 20: `title` on truncated table cells. 21: 12 px more between the readout and Stop. 22: hide "Recents" when it has no entry. 23: the non-GET on load is `useSeenInXManager`/`useCheckOnFocus` and is expected; make sure a failure is swallowed without a console error.
