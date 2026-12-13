# X Manager UI changes (night of 2026-12-12)

X Manager went from five tabs (Suggestions, Build in public, Automation, Your posts, Setup) to three: Today (`/x`), Posts (`/x/posts`) and Setup (`/x/setup`). Old links redirect to the new home of their controls.

## Removed from the UI, and why

One line per item: what it was, why it went, and where its function lives now.

| Removed | What it was | Why it went | Where its function lives now |
|---|---|---|---|
| Suggestions, Build in public, Automation and Your posts as separate tabs | Four of the five old tabs | Their controls were spread over five pages; the plan folds them into three | Today, Posts and Setup. Nothing on them was dropped except the rows below |
| Status line under the tabs | "3 fresh, next closes in 12 min", "1 post on X needs you", "Autopilot: replies on" | The header pill now says what runs by itself, on every tab | The pill; the count on the Today tab; the "ready / other fresh posts" count in Replies; each post's own countdown |
| Stories to draft from (`NewsRow`) and the "Draft next story" button and palette command | The news list under Suggestions and the button that drafted the next news story | The news engine's entry points are cut tonight (step 3d: its loops, the 18 sources and `/api/engine/next`), so both would call a route that is gone | Nowhere. Paste a link on Today still gives replies to any post, and project stories still come by themselves |
| Formats panel | The table of viral formats in Setup | The format library and its route (`/api/learning/formats`) are cut in step 3a | Nowhere |
| "Remix a viral format" button | Asked for a remix of a viral post's format | Remix and its route (`/api/shiplog/remix`) are cut in step 3a. Not on the plan's removal list: say so if you want it back | Nowhere. "Make today's ship log" stays, on Posts under Story history |
| Sync schedule | The Auto switch and "every 30 min" picker beside Learn now | The learner's timer is cut (step 3b); a sync now runs only when asked | Setup, Voice and rules: "Sync now", with what the last run did |
| "What changed, newest first" (the ledger) | The list of every change the learner made to the rules | The learner loop that wrote it and its route (`/api/learning/ledger`) are cut in step 3b | Each rule still shows where it came from and the decision behind it, in Setup, Voice and rules |
| The reviewer section and "Measure it now" | Whether the reviewer chooses which draft goes out, its score, and a button to measure it | The reviewer was right 43 to 56% of the time against a bar of 70% and is deleted in step 3c | Nowhere. The pass/fail checks decide, and their results are in "How this was made" on every draft |
| Posts gate sentence in the Posts tooltip | "Reviewer: right 53% of the time, needs 70%…" | It described the reviewer above | Nowhere |
| "Can a judge tell your lines from its drafts?" | The voice check and its button | It had no results (0 rows) and is cut in step 3e | Nowhere |
| Daily bars (the hand-drawn one) | Impressions by day, last 28 days, as a bare SVG with no axis or tooltip | The plan removed it; the owner then asked for real charts, so it is back as a proper one | Posts, Numbers: "Views by day posted", with an axis, a tooltip per day and the same numbers as a folded table |
| Heat map | Median views by weekday and hour | The plan removes it: too few posts per cell to mean anything | The line on Posts under "From your own work" still says which hours and days posts go out at |
| Limits inside tooltips | Each channel chip's tooltip listed its limits | A limit he can change should not hide in a tooltip | Setup, Automation, as a form; the main ones also stand on each channel's card on Today |
| "A file dropped there is read within ten minutes" | The note under the import folder | The 10-minute import loop is cut in step 3e | The "Read the folder now" button, same place |
| Old keyboard list on the shortcut sheet ("Draft queue": ↑ ↓, Q, N, P, ⇧←) | Keys of a draft queue that no longer exists in the code | They did nothing | The sheet now lists the keys that work: the story card's, the reply card's, Ctrl+Z, G then X |

## Kept, but moved or folded

- Old news drafts: Posts, Old drafts, closed by default, with the expired count. Each can still be posted or discarded.
- "What could be posted today": Today, folded under the story.
- Earlier stories and what went out: Posts, Story history.
- The feed and step timeline: Posts, Log. A row is one line and opens to the posts and the work; 12 rows show before "Show all".
- Read and reach chips (reads today, fresh an hour, under 5 views at 1 h, the home feed's state): Setup, Accounts and searches.
- Projects and "Sync GitHub now": Setup, Projects. The button also shows on Today when there is no story.
- Provider keys and models: `/settings`, untouched.

## Added

- The state pill and Stop everything in the header, on every tab and on the phone.
- Off, Draft, Auto for Replies and for Posts, on Today, with "3 of 8 today".
- Reply drafts that passed every check, each as a card with Send, Edit, Write again, Dismiss with a reason and "How this was made".
- The limits form with ceilings, the dry-run state, and the Auto flag per account and per search, in Setup.
- A count of lines in use per voice source.

## Calls removed from `ui/src/api.ts`

Nine calls that no page uses any more. The server routes are untouched by this branch; steps 3a to 3e remove most of them.

| Call | Route | Why it went |
|---|---|---|
| `draftNext` | `POST /api/engine/next` | Gone: the "Draft next story" button and command are removed; the route is cut in 3d |
| `newsFeed` | `GET /api/x/feed?kind=news` | Gone: the stories fold is removed with the news entry points |
| `ledger` | `GET /api/learning/ledger` | Gone: the ledger list is removed; the route is cut in 3b |
| `formatLibrary` | `GET /api/learning/formats` | Gone: the Formats panel is removed; the route is cut in 3a |
| `runRemix` | `POST /api/shiplog/remix` | Gone: the Remix button is removed; the route is cut in 3a |
| `measureReviewer` | `POST /api/learning/reviewer/measure` | Gone: the reviewer section is removed; the route is cut in 3c |
| `reviewer` | `GET /api/learning/reviewer` | Gone: nothing called it already; the route is cut in 3c |
| `checkVoice` | `POST /api/voice/check` | Gone: the judge test is removed; the route is cut in 3e |
| `setLearningSchedule` | `PUT /api/learning/sync/settings` | Gone: the sync schedule is removed; the route is cut in 3b |

## Now folded or a step further away

Nothing he needs was dropped, but these take one more click than before:

- **The log's posts and step timeline.** Each log row was an open card; it is now a line that opens. Rows after the twelfth are behind "Show all".
- **Old drafts.** They were in the Suggestions list; they are now in a closed fold at the bottom of Posts.
- **Setup's sections.** One is open at a time. Watched accounts are under "Accounts and searches", rules under "Voice and rules".
- **Each channel's limits.** A hover on Automation showed them; now the main ones are on the channel's card on Today and the rest in Setup, Automation.
- **Projects and History of Build in public.** They were on the same page as the story; they are now in Setup, Projects and Posts, Story history.
- **The posts on X's scheduled list.** They were rows inside the feed; they now have their own section at the top of Posts, and still show in the log.

Nothing was put back in folded form: every other removal is a control whose server route is cut tonight, so a kept control would only fail.

## New dependencies

Added after the owner allowed installs. After merging, run `npm install` in `ui/`.

| Package | Version | License | Why | Cost |
|---|---|---|---|---|
| `recharts` | ^3.11.3 | MIT | The "Views by day posted" chart on Posts, Numbers: a real axis, a tooltip per day and resizing, which the removed hand-drawn bars lacked. Styled only with our tokens (`--accent`, `--line`, `--text-3`, the mono face) | A separate chunk of 418 kB (119 kB gzipped) that loads only when Posts is opened; the main bundle is unchanged |

Considered and not added:

- **evilcharts** (MIT): it is Recharts plus shadcn and Tailwind styling. We use its base, Recharts, directly, so nothing of it is needed.
- **affectui** (free items MIT): its files arrive through the shadcn CLI and carry their own class names and colours, so a verbatim copy would need restyling to our tokens anyway. `ui/ApprovalCard.tsx` and `ui/AgentCard.tsx` keep its structure in our own parts. I did not download its files to compare line by line.
- **beui, boardui, uiarc**: all need Tailwind (boardui also React Aria and TanStack Table); uiarc's free licence was not verified. Not usable without converting the app.
- **kobra, horizonx**: personal-use or paid only.
- **A second chart for the medians.** Six numbers read better as the table they already are; the heat map stays out because there are too few posts per cell.

# Whole-app revamp (2026-12-13)

The owner found the three-tab X Manager still noisy and asked for the whole app to be made calm. `ui-revamp-critique.md` has the critique, the choice (keep our tokens; no Tailwind or shadcn) and the design system. This is the record of what changed.

## In one paragraph

Words he will send are serif; controls are sans; mono is left for code and keys. Ink does the work at three strengths. Green now means only "on and working", amber "needs you", red "failed"; blue is gone, and the primary button is ink. A state is a shape and a word, and the normal state is not printed. Groups are made by space and a hairline, and a card is kept only for a thing that waits for a decision. Detail is one click or one hover away.

## What each library gave, and its licence

No dependency was added and no code was copied. Each row is an idea or a set of measured values, re-made in our own CSS and components.

| From | Licence | What was taken | Where it is |
|---|---|---|---|
| HorizonX | Paid; nothing copied | Ink at alpha steps in place of several greys; colour only for status; an ink primary button; a hairline or a shadow, never both; sentence-case metadata at 12 px | `styles.css` tokens; `.btn-primary`; every `.mono` line |
| Kobra | Free tier, personal use (allowed by the owner for this project); values only | The sliding pill: 250 ms on `cubic-bezier(0.22, 1, 0.36, 1)`, a face of a half-pixel ring and a 1 px shadow (light) or an inset 1 px ring (dark). The palette: radius 14, 2 px blur | `--pill-face`, `--pill-shadow`; `.mode-pill`, `.segmented`; `.palette` |
| affectUI | MIT (free items) | Tool Call Card's pattern: one row, status as an icon and a word, only an error coloured, detail behind a `grid-template-rows` expand, and it opens itself when something is wrong | `ui/Fold.tsx`; the "other fresh posts" rows (`x/ReplyItem.tsx`); the log's status marks (`x/posts/Log.tsx`) |
| transitions.dev | Its own licence: free to use and modify | Accordion 250 ms on `grid-template-rows`; tooltip in after a short delay and out at once; one curve, enter slower than exit | `.fold`; `.tooltip`; `--dur-*` |
| EvilCharts | MIT | The chart's dress: no axis lines or tick marks, a dashed grid on the value axis only, no hover band, the bar under the pointer in full ink | `x/posts/ViewsChart.tsx` |
| BoardUI | MIT (free tier) | Stat and table conventions: label above the figure, no box per stat, numbers right-aligned and tabular | `.an-stats`, `.an-table`, `.data-table .num` |
| Arc (uiarc.dev) | MIT (free tier) | Nothing yet. It needs no Tailwind, so it is the one to take a data grid from if a screen ever needs one | |
| beUI, libraries.dev, bencho.dev | MIT | Nothing: they are effects, and the brief is the opposite | |

One correction to last night's notes: `ui/ApprovalCard.tsx` said it followed "affectui's Approval Card (MIT)". That component is Pro, not MIT. Our card is our own markup and CSS and the comment now says so.

The one EvilCharts idea left out on purpose is the hatched fill for an unfinished day: a texture is for print and colour-blind modes, not for decoration.

## Before and after, counted on the same data

| On one screen | Before | After |
|---|---|---|
| Today: filled buttons | 4 green | 2 ink (one per ready reply) |
| Today: ticking `mm:ss` clocks | 5, three of them red | 0. "40 min left", amber in the last ten minutes |
| Today: chips | 11, in three colours | 0 |
| Today: "How this was made" lines | 5 | 0 until a card or row is opened |
| Today: picture descriptions | 7 lines | 0 until asked for |
| Today: bordered boxes above the first reply | 9 (header pill, Stop, two channel cards, their switches) | 2 mode switches and Stop |
| Posts: coloured status boxes in the log | 12 | 0. A grey tick and a word; red only on the two failures |
| Posts: stat boxes | 7 | 4 figures, no boxes; 3 more in the breakdown |
| Posts: tables and lists open | 6 | 0. One fold |
| Setup, accounts: `AUTO` labels | 24 | 1 column heading |
| Setup, accounts: icon buttons in view | 48 | 0 until a row is hovered or focused |
| Setup, automation: uppercase mono headings, `ceiling` chips | 5 and 4 | 0 and 0. The bound shows on the row being edited |
| Settings: `Ready` printed | 11 | 0. Only "Used up" and "Resting" are said |
| Hues with a meaning | 4 (green, blue, amber, red) | 3, and green no longer means "press this" |
| Places in the code that set a line of metadata in mono | 137 | 0. Mono is code, keys and env names |

## Folded, or one step further away

Every control is still reachable. These now take a hover, a focus or a click:

| What | Where it is now |
|---|---|
| Reply card: Edit, Write again, Dismiss | Icons that appear when the card is hovered or holds the focus. The keys E and R and the Dismiss reasons are as before |
| Reply card: the kind of reply, the reach figures, the character count, "passed every check", the link to the post, the steps | "Details" on the card. The count shows by itself from 240 characters |
| Other fresh posts: the post as on X, its options, Write again, Draft a quote, "Already replied from X?", the steps | The row opens. It opens by itself while a task runs, when one failed, and while a reply is being looked for on X |
| Other fresh posts: Dismiss | An icon on the row, on hover or focus |
| What the vision model read in each picture | "What the writer saw in the pictures", inside the opened row |
| Channel lines on Today: "a draft rests 30 min first", "scheduled at least 60 min ahead", the links to Limits and to who gets Auto | Appear when the line is hovered or focused; all of it is also in Setup |
| Story card: the plan (what changed, why a stranger cares, the one number, the picture) | "The plan", folded. Last night it was open |
| Story card, each version: the angle, why it was marked so, the picture note, the writer's note | "Notes" on the version. The count shows by itself from 240 characters |
| Story card: the newest retry's plan and versions | Folded like the earlier retries |
| Story card: the list of ten keys under it | Three keys and "press ? for all of them"; the sheet has the full list |
| Posts, Numbers: impressions and engagement for 7 days, reply share, the three tables, top posts, follows, the week's mix | "The breakdown", one fold |
| Posts, Numbers: "no earlier N days to compare" | Not printed. A change is shown only when there is one |
| Posts, Log: filter counts of zero | Not printed |
| Posts: the caption beside each section heading | Removed; the headings say it |
| Setup: the line of live facts under each section in the rail | Removed. The section itself says it |
| Setup, Accounts: Pin, Remove, Pause on a row | On hover or focus. The Auto switch is always shown, and a pinned account keeps a small pin beside its name |
| Setup, Accounts: "read 23 min ago", best views, a search's schedule | In the row's tooltip |
| Setup, Automation: each limit's bound ("at most 2") | Shown on the row being hovered or edited, and at once when a value breaks it |
| Setup, Voice: the counts under the voice profile | "Built from 33 posts: the counts", folded |
| Setup, Voice: Delete on a rule | On hover or focus; the switch is always shown |
| Sidebar: Model, Bridge, Job engine | One line, "Services connected". A service that is down gets its own red line. The tooltip still lists all three with the model's temperature and speed |
| Skills: "Use when" | Shown when the skill is opened |
| Projects: the build log | "Build log, 126 commits in 14 days. Latest: …", folded |
| Projects: Refresh and Remove | On hover or focus |
| Projects, Setup projects: `active` | Not printed; only another status is |

## Bugs found on the way and fixed

- **Skills rows were grey slabs.** The row is a `<button>` with no background reset, so the browser painted its default.
- **Settings marked all four sections as current.** `NavLink` matches on the path, and the four share one; they are plain links now.
- **"Top posts" floated in the middle of its column** on Posts: the grid stretched its cells.
- **The tooltip could run off the left edge** next to the sidebar; it is kept inside the window.

## The autopilot contract, reconciled with the server

The safety layer landed while this was under way (`crates/server/src/autopilot.rs` on `feat/x-pipeline-review`). Last night's UI had guessed some shapes; these now match the server.

| What | Was (guessed) | Is (the server's) |
|---|---|---|
| A channel's mode | `mode: { replies, posts }` at the top | `replies.mode`, `posts.mode`, with `fell_back` and `waiting` beside them |
| Auto dropped to Draft by itself | Not shown | The reason shows under the channel on Today and in Setup, Automation |
| The day's count | `today.replies = { sent, cap, drafts }` | `{ sent, drafted, remaining, limit, waiting }` |
| Limit names | `replies.window_start`, `replies.auto_kinds`, `posts.project_per_day`, `posts.project_gap_minutes`, `reading.window_*`, `replies.draft_max_age_minutes` | `replies.send_from`, `replies.send_until`, `replies.kinds`, `posts.per_day`, `posts.gap_minutes`, and the new `posts.min_score`. The two that the server does not have are gone from the form |
| Which way a limit is bounded | Every ceiling was a maximum | A count, the last send hour and the oldest post are bounded above; a gap, a reach figure, the first send hour and the mark are bounded below |
| A limit looser than its ceiling | A toast | Said in red beside Save, and what he typed stays. The server answers 422 and stores nothing |
| The Auto switch per account and search | body `{ "auto": bool }` | body `{ "on": bool }` |
| Setting a mode | Mode, then a second call to the off switch | One call: Draft and Auto switch the channel on, Off is the off switch |
| "He is here" | Once when X Manager opened | When it opens, then every ten minutes while the page is on screen, and when he comes back to it |
| A reply that waits for his Send | `ready: true` on the post | `held: { fail: null, why: "waiting for your approval (…)" }`, which is what the server sends |

Posts' own hours (`posts.window_start`, `posts.window_end`) are not limits the server lets the UI change, so they show as read-only values "set in asterick.toml".

One thing to decide: a page left open and on screen keeps telling the server he is there, so Auto would not fall back after 18 hours. A hidden tab does not. If "there" should mean he touched it, the ping can wait for a key or a pointer move.

## New dependencies

None. `recharts` from last night is the only addition on this branch.
