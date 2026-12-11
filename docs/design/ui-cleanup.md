# UI cleanup: X Manager first (2026-12-12)

Live data on 2026-12-12: the feed's last 50 items were 29 performance rows, 14 news, 4 drafts, 3 learned; autopilot log empty with both channels on; 23 watched accounts, 5 being read; X Manager chat used once.

## 1. Inventory of X Manager today

| Item | Verdict | Reason |
|---|---|---|
| Stream: performance, draft and learned rows | CUT | 58% of the feed is performance rows; all three repeat other tabs. |
| Stream: news rows, "Draft this" | MERGE into Drafts | Only stream item with an action. |
| Stream: "Ask X Manager" chat | CUT | One message ever; normal chat exists. |
| Today strip (`TodayBrief`) | MERGE into a status line | Repeats the tab badge. |
| "Draft next story" in the header | MERGE into Drafts | Only matters there. |
| Queue tab | KEEP, renamed Drafts | Daily. All of it stays. |
| - "send N · answer N" chip on cards | CUT | Reviewer sub-scores he does not act on. |
| Replies: Fresh posts | KEEP, first screen | Daily. |
| Replies: "Your best numbers…" line | CUT | Advice text, no action. |
| Replies: paste-a-link form | KEEP, one row | Only way to reply outside the watch list. |
| Replies: "Accounts it watches" | MERGE into Setup | Tuned weekly; pushes fresh posts down. |
| - "X reads in the last 24 h…" line | CUT unless a wall or pause | Debug counter. |
| Autopilot: switches, pause/resume | KEEP in Activity | The off switch. |
| Autopilot: intro paragraph, settings line | CUT; settings go in the switch's tooltip | Read once. |
| Autopilot: "Scheduled on X" | KEEP, hidden when empty | Cancel is an action. |
| Autopilot: log with checks | KEEP in Activity | "What did it do". |
| Performance: report medians by kind | KEEP as the headline | Median with n is the number to trust. |
| - "Views · 30 days", "Best post", score → views list | CUT | Sums, maxima and raw pairs; nothing to decide. |
| - reads/walls line, "Reads" column, "70" tab count | CUT | Debug. |
| - posts table + detail panel | KEEP in Activity | Opens the post. |
| Learned: sync bar | KEEP in Setup | Learn now, auto switch. |
| Learned: Style / Lessons / Noticed, Add a rule | KEEP in Setup | Edited by hand. |
| - archived stats lessons | CUT from view | 5 of 7 lessons are stale copies. |
| Learned: "Your voice", test result, "Test it now" | CUT | Raw dump; advice says stop the A/B. |
| Learned: "Style defaults from your posts" | MERGE into Style | Same thing, second list. |
| Learned: "What changed" ledger | CUT | Rows read "active · user"; no undo. |

## 2. Target X Manager

Four tabs: **Replies** (`/x`, index) · **Drafts** (`/x/drafts`) · **Activity** (`/x/activity`) · **Setup** (`/x/setup`). Old paths redirect.

Under the tabs, one status line replaces the strip; each part is a link:
`3 fresh, next closes in 12 min` → Replies · `2 stories to review` → Drafts · `Autopilot: replies on, posts off` (or `paused: <reason>`, attention tone) → Activity.

**Replies**
1. **Your live posts**, only when one of his own originals is under 60 minutes old: text, age, views, replies, "Open on X", "Refresh numbers". This is the first-hour follow-up.
2. **Fresh posts**, the existing card, changed:
   - The clock counts down to 60 minutes after posting ("too old"), not to 2 hours. Under 20 minutes old it reads normal, 20 to 60 urgent. From 60 minutes to the 2-hour expiry the card is dimmed and labelled "late" and sorts last.
   - Sort: not late first, then views per minute (`views / age`), highest first.
   - One tier chip from followers: "Reach" at 100k or more, "Relationship" at 500 to 20k. It replaces the followers chip, which moves into the meta line.
   - Actions and reply status unchanged.
   - Empty: "Nothing fresh. Each account is read every N min" (`reply_loop.cadence_minutes`), linking to Setup.
3. **Paste a link**: input and button on one row, results below.

**Drafts**
1. On-X strip (posts being checked or needing a yes/no).
2. Current story: header, version cards, key hints.
3. Up next.
4. **Stories**: the news rows from the feed, newest 10, folded behind "N stories to draft from", with "Draft this" / "Draft a quote". Open by default when the queue is empty, next to "Draft next story".

**Activity**
1. Two switches, Posts and Replies, each with state chip, pause reason and Resume. Settings in the tooltip.
2. Scheduled on X (only when not empty): time, text, "Cancel on X", "I deleted it".
3. **Medians, last 28 days**: one row per kind from `/api/x/report` (Replies, Quotes, Original posts): count, median views at 24 h, n. Followers then → now as a fourth cell. For replies add median share of the parent's views (`views / parent_views`; `/api/me/posts` already returns `parent_views` and `reply_to_handle`).
4. One list, segmented **Autopilot | Your posts**:
   - Autopilot: the log rows as today.
   - Your posts: the table with Posted, Post, Views, "× median" (of its kind), Likes, Replies; row opens the detail panel; "Refresh from X" in the toolbar.

**Setup**
1. Accounts: the loop switch with cadence; pause and Resume when paused; reads line only when walls > 0. "Reading" accounts listed; "Waiting for a slot" folded with a count; add form; Suggested with the reason and Add (this is the mutuals list).
2. Rules: sync bar; Style (house defaults included, labelled "from your posts"); Lessons (active only); Noticed; Add a rule.

Not in this build: the "what is happening now" card. The server has no data for it.

## 3. The rest of the app

- **Sidebar**: cut the Phone dot (always "not reported"). Point the Model, Bridge and Job engine dots at `/settings#system`; the hashes they use now do not exist. Cut the "Needs you" item; the Job Manager badge already carries the count.
- **Inbox** (`/inbox`): merge into Jobs Queue. Its rows (prompts, failed runs) become the first segment, "Needs you". `/inbox` redirects; `G I` goes there.
- **Chat**: no change.
- **Settings**: cut "Configuration" (a static description of `asterick.toml`). Sections: Providers (default), System, Phone access, Never mention. "Local model" controls move to the top of System. In Providers, fold Routes behind a `details`.
- **Jobs**: cut the Learned tab (a placeholder). Cut the Stream tab, whose content is in Jobs, Runs and Tracker. Tabs: Queue (index) · Jobs · Tracker · Runs · Profile. The strip's "waiting on you" links to Queue.

## 4. Steps for the builder

1. `App.tsx`: X routes `index → Replies`, `drafts → XQueue`, `activity → Activity`, `setup → Setup`; `Navigate` redirects for `queue`, `replies`, `autopilot`, `performance`, `learned`, `/inbox`, `/jobs/learned`. Jobs index → `QueuePage`.
2. Delete `x/XStream.tsx`, `x/StoryGroupRow.tsx`, `x/StoryDrafts.tsx`, `x/streamBlocks.ts`, `x/FeedItemRow.tsx`, `x/TodayBrief.tsx`, `x/LearnerPanel.tsx`, `x/ReportPanel.tsx`, `jobs/JobsLearned.tsx`, `jobs/StreamPage.tsx`, `jobs/streamEntries.ts`, `shell/Inbox.tsx`. Drop their CSS from `x/x.css`, `jobs/jobs.css`, `shell/shell.css`.
3. `x/XLayout.tsx`: four tabs (badge on Drafts only), new `x/StatusLine.tsx` built from `useFreshPosts`, `useReviewCount`, `useAutopilot`; no header action.
4. `x/FreshPosts.tsx`: clock, tiers, sort, late state as in section 2. Keep the exports the phone uses (`FreshPosts`). New `x/LivePosts.tsx` from `useMyPosts`. `x/Replies.tsx`: LivePosts, FreshPosts, paste row; remove `Authors`.
5. `x/XQueue.tsx`: add the Stories section using `NewsRun` from `x/NewsRow.tsx`, fed by `api.xFeed` filtered to `kind === "news"`; if the server can filter cheaply, add `?kind=news` to `x_feed`. `x/DraftCard.tsx`: remove the send/answer chip.
6. New `x/Activity.tsx` from `Autopilot.tsx` and `Performance.tsx` (delete both; move `useRefreshMyPosts` to `x/hooks.ts`, fix `CommandPalette`). Add `parent_views`, `reply_to_handle` to `Post` in `api.ts`.
7. New `x/Setup.tsx` from `Authors.tsx` and `Learned.tsx` (delete `Learned.tsx`); house rules come from `api.rules` filtered by `file === "house"`.
8. Shell, Settings, Jobs changes from section 3: `shell/Sidebar.tsx`, `shell/places.ts` (`PLACES`, `JUMPS`), `shell/tasks.ts` (`ownerPath`), `shell/WorkingOn.tsx` (paths), `shell/ShortcutSheet.tsx`, `jobs/QueuePage.tsx`, `jobs/JobsLayout.tsx`, `screens/Settings.tsx`, `screens/Providers.tsx`, `screens/System.tsx`.
9. Remove unused `api.ts` methods and types, then these endpoints if nothing else calls them: `GET /api/x/session` (and the `x_manager` session kind), `GET /api/learning/learner`, `GET /api/learning/ledger`, `POST /api/learning/eval`, `GET /api/drafts/verify/preview` (no UI caller today). `/api/x/feed` stays for news.

Tokens, `ui/src/ui/*` primitives and class names stay; no new dependency.

## 5. Acceptance

- `npm run typecheck` and `npm run build` pass in `ui/`; `cargo check` passes if endpoints were removed.
- `npx knip` (or `tsc --noUnusedLocals`) reports nothing unused in `ui/src`; no reference to a deleted file or old path outside the redirects.
- X Manager has exactly four tabs; `/x` opens Replies; each old path redirects.
- Screenshots of `/x`, `/x/drafts`, `/x/activity`, `/x/setup`, `/settings`, `/jobs` after data loads. Headless Chrome with `--virtual-time-budget` hung on most pages and `--timeout=10000` captured before data; script a wait or check by hand.
- With no fresh posts and no drafts, Replies and Drafts show no empty section headings.
- A fresh post 25 minutes old shows an urgent clock counting to 60 minutes; one 70 minutes old is dimmed, last.
- The phone app (`phone/PhoneApp.tsx`) still shows the queue and fresh posts.
