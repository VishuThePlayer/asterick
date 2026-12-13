# UI inspection, live at 127.0.0.1:8790 (2026-12-13)

Read-only pass with puppeteer-core (GET only; non-GET requests were aborted). Pages: /x, /x/posts, /x/setup, /, /projects, /skills, /settings, /jobs and its four sub-pages. Viewports 1899x1058, 1440x900, 1280x720, 390x844. Light and dark, scrolled top, middle and bottom. Screenshots: `C:\Users\vishu\AppData\Local\Temp\xpr-shots\inspect\<page>-<width>-<theme>-<top|mid|bot>.png`. Script: `xpr-work\insp.mjs`, raw metrics `xpr-work\out.txt`.

## The owner's report: what the live app does

Measured by bounding box while scrolling the page's scroller to the middle and the bottom, at every viewport:

- Header (`.workspace-header`) stays at y=0, height 104 (190 on phone). It does not scroll away.
- Sidebar stays at y=0 with height equal to the viewport. Its panel fills the full height. `New chat`, `Search`, `Skills` and `Projects` do not move.
- `document.scrollHeight` equals the viewport height everywhere. Only `.scroll` scrolls.
- The served bundle (`index-DeaQujqC.css`) matches source: `.shell{height:100dvh;overflow:hidden}`, `.workspace-header{flex:none}`, `.scroll{overflow-y:auto}`.

So issues 1 and 2 below could not be reproduced here. Likely explanations: (a) his browser held the bundle from before the 12:43 rebuild (hard reload needed), or (b) the screenshot was a stitched full-page capture, which unrolls `.scroll` and shows exactly those symptoms. The gutter (3) and the Model line (4) do reproduce.

## Issues, by severity

### High

1. **Header and sidebar scroll away (owner report).** /x/posts, 1899x1058. NOT reproduced (see above). Layout is correct at `shell/shell.css:2` (`.shell` 100dvh, overflow hidden), `:68` (`.workspace-header` flex none), `styles.css:113` (`.scroll`). Fragility to check: nothing prevents a future page from rendering outside `.scroll` and the shell has no fallback. Screenshot: posts-1899-light-mid.png.
2. **Sidebar panel ends partway (owner report).** Not reproduced: sidebar 0..1058 at 1899, 0..900 at 1440. `.sidebar` is a flex child of `.shell` with `align-items: stretch`, `shell/shell.css:9`. A stale bundle or a full-page capture would cut it. Screenshot: posts-1899-light-mid.png.
3. **Large empty gutter on the left.** /x, /x/posts, /x/setup at 1899 (and 1440). Content column is 1056px (`--col-wide: 66rem`, `styles.css:56`) centred in a 1651px main, so ~298px is empty each side. Meanwhile the header title and tabs sit hard left at x=280 (`.workspace-header` padding, `shell/shell.css:68`), so the title edge and content edge differ by 280px. Jobs queue uses a 720px column, so the same page chrome has three widths (X 1056, Jobs 720, Jobs/jobs 1012). Fix direction: align header to the column, or widen/left-anchor content. Screenshots: posts-1899-light-top.png, today-1899-dark-top.png, jobs-1899-light-top.png.
4. **"Model is not connected" is passive.** Every page, sidebar footer (`shell/Sidebar.tsx:177-198`). It is a small red line at the bottom, but chat (`/`) shows a normal composer with a live send arrow and no warning near it, and /x/ "Write options" and "Suggest replies" look enabled. A user types, sends, and only then learns the model is down. Needs an inline notice at the composer and disabled or labelled buttons. Screenshot: chat-1899-light-top.png, today-1899-dark-top.png.
5. **/settings stuck on "Connecting…" under GET-only access.** 1899 and 1440, both themes; the 390 shots do render. `App.tsx:39` returns a bare `<p>Connecting…</p>` while `session.isPending`, with no sidebar, timeout, retry or error state. Inconclusive for the owner (my aborted POST may be the cause), but the state has no escape. Screenshot: settings-1440-light-top.png.
6. **Phone: X Manager header takes 190px of 844 (22%) and stays fixed.** 390 on /x*. Pill row, Stop everything and tabs stack because `.workspace-title { flex-wrap: wrap }` (`x/x.css:353`), leaving ~650px to scroll. Screenshot: posts-390-light-top.png.

### Medium

7. **Phone: horizontal overflow in Job Manager.** 390 on /jobs/*. `stat-item` right edge at 448px, ticker at 394px, in a 390 viewport (the strip is clipped, "0 runs live" cut off); `jobs/jobs.css` stat strip has no wrap or scroll affordance. Screenshot: jobs-390-light-top.png.
8. **Phone: tabs and jump-nav clip with no cue.** 390. "Profile" on Jobs tabs and "Story history" on /x/posts jump-nav are cut at the edge (`.tabs` `overflow-x:auto; scrollbar-width:none`, `ui/ui.css:94`; `.jump-nav`, `x/x.css:297`). No fade or arrow. Screenshots: jobs-390-light-top.png, posts-390-light-top.png.
9. **Phone: data table overflows.** /x/posts 390, `data-table` right edge 438. Scrolls inside its scroller, but nothing shows it scrolls.
10. **Link overflowing the column at 1440 and 1280.** /x/posts, an `a.link` right edge at 1518 (1440) and 1438 (1280), past the viewport. Probably the "Scheduled on X" external link in the first section; no hscroll but it is clipped.
11. **Content flush against the header line when scrolled.** /x/setup, 1899 bot: the setup rail and rows sit directly under the header hairline with no fade or shadow; `.setup-rail` is `position: sticky; top: 0` (`x/x.css:340`) and `.jump-nav` is `top: 0` (`x/x.css:297`), so sticky elements touch the header border and text is cut mid-row. Screenshot: setup-1899-light-bot.png.
12. **Jobs stat strip misaligned with everything.** /jobs 1899: strip starts x=272, header title x=280, queue column x=730. Three left edges. Screenshot: jobs-1899-light-top.png.
13. **Wasted space on Jobs.** /jobs/tracker, /jobs/runs: column 181px and 148px tall in a 580px pane; empty states are tiny text at the top. Page-size varies per tab so the tab content jumps.
14. **Chat empty state is not vertically centred with the sidebar and has no header.** `.chat-empty` pads 12vh at the bottom (`styles.css:136`); no title or model/state indicator, which is why issue 4 has nowhere to appear. Screenshot: chat-1899-light-top.png.
15. **Projects and Skills have no workspace header.** They use a bare `.column` page title (`styles.css:114`) whereas X and Jobs use `WorkspaceHeader`; scroll position hides the title and there is no sticky chrome. Screenshot: projects-1899-light-top.png.
16. **`scrollbar-gutter: stable both-edges`** on `.scroll` (`styles.css:113`) reserves a gutter on both sides, adding ~15px of asymmetric-looking padding next to the header's own padding. Contributes to issue 3.

### Low

17. Low-contrast helper text: `--text-3` captions (e.g. "30 min left", "Scheduled on X 0", `asterick.toml only`) in light theme look roughly 3:1 on the page ground. Screenshots: today-1899-dark-top.png, setup-1899-light-bot.png.
18. Disabled steppers and the disabled `Save limits` button are close to the page tone; hard to tell disabled from loading. setup-1899-light-bot.png.
19. "Reading a post's pictures" spinner row appears and disappears in the sidebar footer on /, /x/posts, not in dark /x; layout of the footer shifts (Settings row moves 30px). chat-1899-light-top.png vs today-1899-dark-top.png.
20. Posts table shows long truncated titles with an ellipsis and no tooltip (`History doesn't repeat but this fear is looking like a typi…`). posts-1899-light-mid.png.
21. Header action pills ("Replies Off / Posts Off / Reading on") are tiny, non-obviously interactive, and sit next to a destructive red "Stop everything" with no separation. today-1899-dark-top.png.
22. "Recents" in the sidebar has a single entry `hy`; dead-looking list with no empty/loading state differences.
23. On load the X pages issue a non-GET request (blocked by my interception, logged as `ERR_FAILED`); with GET-only access this may log console errors. Source likely `x/useCheckOnFocus.ts` or `useSeenInXManager`.
24. Page worked under networkidle only after ~30s on chat (SSE keeps the network busy); not a UI bug, but means "loading" is never observable to tooling.

## Animation opportunities (only where they help)

- **Sticky header shadow on scroll.** Fade in a 1px line plus soft shadow on `.workspace-header` once `.scroll` is scrolled (an IntersectionObserver sentinel); fixes the flush-content feel in issue 11.
- **Tab content transitions.** A 120-160ms fade/slide on tab change in `XLayout` and the Jobs layout so Today/Posts/Setup do not hard-swap, and Jobs tabs stop jumping height (issue 13).
- **Card enter/exit.** Draft, reply and job cards (`DraftItem`, `ReplyItem`, queue cards): height-collapse plus fade on Skip, Apply or discard, so the next card slides up instead of snapping.
- **List reorder.** Posts and fresh-posts rows moving as ranks or "min left" change: FLIP reorder animation.
- **Toasts.** Slide-up and fade for `ToastViewport`; respect reduced motion.
- **Model-down notice.** A short slide-in of an inline "Model is not connected" bar (issue 4) rather than a silent line.
- **Skeletons.** `ui/Skeleton.tsx` exists; use it for /settings "Connecting…" and Jobs empty tabs instead of bare text.
- Do not animate: the sidebar rail (already animated), tables, or the stat strips.
