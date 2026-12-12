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
| Daily bars | Impressions by day, last 28 days, as a bar chart | The plan removes it: with about 40 posts it showed noise | The 7-day and 28-day impression tiles and the per-kind tables on Posts, Numbers |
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
