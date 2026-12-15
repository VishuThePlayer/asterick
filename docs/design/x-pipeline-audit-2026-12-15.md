# X pipeline audit against its review (2026-12-15)

Audit of main at `ad05868` against the brief (`overnight-goal.md`), the review (`x-pipeline-review-fable-2026-12-12.md`), the plan (`x-pipeline-plan-fable-review.md`) and the 13 Dec tests (`overnight-tests-e2e.md`).

How it was checked: source reading, `git log`, `grep`, and one read-only look at `data/asterick.sqlite` (`mode=ro`). Nothing was built, run, started or sent. So DONE below means "the code on main does it"; it does not mean "seen working today". The line numbers are those of `ad05868`.

## What matters most

1. **Auto now replies to anyone a keyword search finds, and the screen says it does not.** `auto_reply_any = true` (`asterick.toml:355`) skips the allow-list test (`autopilot/replies.rs:153`). Since 14 Dec, 409 of 431 reply candidates came from searches, and 181 of them from `crypto min_faves:100`. The confirm dialog for Auto still says "only under accounts and searches flagged Auto" (`ChannelCard.tsx:35`).
2. **The kept automation has sent nothing.** Replies have been on Auto since 13 Dec: 0 sent, 366 skipped, 3 failed. Posts have been on Auto since 13 Dec: no draft was made at all, so nothing was scheduled. The three fixes for this (Opus judge, `auto_reply_any`, reviving unreadable accounts) landed on 15 Dec and none has been seen working.
3. **Nothing on main after `f48cd65` (13 Dec, 11:31) has had an end-to-end run.** That is about 25 commits on the X pipeline and 13 migrations (0039 to 0051). The saved test configs name `relay:claude:haiku`, which the current binary refuses, so they cannot even start it.
4. **The curated watch list is dead.** 25 of the 28 watched accounts are `unreadable` since 13 Dec ("Failed to fetch", three errors each). The 3 still read are off-niche and have Auto off. This is why replies "waited for you", and it is the real cause behind the `auto_reply_any` decision.
5. **The cuts, the three tabs, the safety layer and the moved settings are in place.** Of 82 items: 61 done, 16 partly, 5 missing.

## 1. Status of every item

Measured against the review **as changed by the owner's overrides and the plan**. Where an override reverses a cut, the target is "kept, and its controls still reachable".

### A. The plan's ordered steps

| # | Item | Status | Evidence |
|---|---|---|---|
| A0 | Step 0: baseline, backup B0, inventory | DONE | `overnight-baseline.md`, `overnight-inventory.md` (`49e788e`) |
| A1 | Step 1: the safety layer | DONE | `d19e0bf`, `021b6b9`; `autopilot/safety.rs`; migration `0038_autopilot_safety.sql`. Detail in table B |
| A2 | Step 2: the UI in three tabs | DONE | `2053999`; `ui/src/x/XLayout.tsx:24-28` |
| A4 | Step 4: merge, every `/api/` string in the UI checked against the route table, release build | DONE | Merge `54e1d83`. Re-checked today by script: 139 UI paths, all in the 145-route table. The build was not re-run |
| A5 | Step 5: tests and report | PARTLY | Done for 13 Dec (`overnight-tests-e2e.md`, click test at `f48cd65`). Nothing since; see section 6 |

Steps 3a to 3e are rows C2, C3, C5, C6, C7 and C9.

### B. The safety layer (plan a.2)

| # | Item | Status | Evidence |
|---|---|---|---|
| B1 | Off, Draft, Auto per channel; Draft the default | DONE | `safety.rs:26-34`; `ChannelCard.tsx:98-108`. Live: both channels on Auto |
| B2 | 2 replies an hour | DONE | `asterick.toml:349`; `autopilot/mod.rs:469-475`; UI `pilot.ts:81` |
| B3 | 8 replies a day | DONE | `asterick.toml:350`; `mod.rs:481`; UI `pilot.ts:82` |
| B4 | 1 reply per author a day (Auto only) | DONE | `asterick.toml:351`; `mod.rs:498-512`; UI `pilot.ts:83` |
| B5 | A random gap of 20 to 40 minutes | DONE | `asterick.toml:357-358`; `mod.rs:484-491`; UI `pilot.ts:85-86` |
| B6 | Quiet hours for sends, 09:30 to 22:30 | DONE | `asterick.toml:360-361`; `mod.rs:461-468`; UI `pilot.ts:88-89`; the card says "Quiet hours until 09:30: drafts wait" (`cardNotice.ts:16-18`, `621f6b3`) |
| B7 | Reading only 09:00 to 23:00, searches too | DONE | `asterick.toml:196-197`; `engine/search.rs:187`; `engine/authors.rs:192`. Shown in Setup, set only in the file (`AccountsSection.tsx:257`) |
| B8 | Only `add`, `take`, `question` go out alone; a reaction is a draft | DONE | `asterick.toml:353`; `replies.rs:709-713`, `:1048-1050`; UI `pilot.ts:92` |
| B9 | Post age: 30 min for Auto, 2 h for drafts | DONE | `asterick.toml:365-366`; `replies.rs:171-177`, `:1054` |
| B10 | Reach: 1,000 views or 5,000 followers | DONE | `asterick.toml:344-345`; `replies.rs:218-221`; UI `pilot.ts:95-96` |
| B11 | Niche-only targets: an allow-list flag per account and per search, checked in `eligible` and again in `send` | PARTLY | Built: `store/authors.rs:728-745`, `replies.rs:144-157`, `:1046-1047`, switches at `AccountsSection.tsx:386-390` and `:550-554`. Switched out: with `auto_reply_any` the flag is never read (`replies.rs:153`) |
| B12 | An account switched off always wins over a search flag (sign-off fix 2) | PARTLY | The SQL holds it (`authors.rs:736-739`); `auto_reply_any` bypasses the whole test |
| B13 | Searches are drafts only by default | PARTLY | All 6 search flags are 0 in the live database, but `auto_reply_any` sends under them anyway. The note beside the switches still says X's rules forbid it (`AccountsSection.tsx:464`) |
| B14 | Never-reply list, checked again right before each press | DONE | `replies.rs:1015-1027` (auto), `:1203-1209` (his Send); the file's list is synced at start (`server/main.rs:113`); test `a_post_by_ramxcodes_never_reaches_compose` (`replies.rs:2535`) |
| B15 | Kill switch: Stop everything, on every tab | DONE | `PilotHeader.tsx:97-108`; `server/autopilot.rs:636-644` (both channels off, reading off; the search watch obeys the same switch, `search.rs:184`) |
| B16 | Auto pauses itself on a failed press, an X wall, two replies that never turned up | DONE | `replies.rs:1091-1110`; `store/autopilot.rs:1099-1116` |
| B17 | Auto stops at the daily cap | DONE | `mod.rs:481` ("the day's replies are used") |
| B18 | Falls back to Draft when 3 of the last 5 replies had under 5 views | DONE | `safety.rs:298-311` |
| B19 | Falls back to Draft after 18 h without him in X Manager | DONE | `safety.rs:17`, `:292-296`; real input only (`pilot.ts:191-203`) |
| B20 | Ceilings live in the file; the UI may only tighten | DONE | `safety.rs:177-248`, `:256-261`. One exception by design: `auto_reply_any` may be looser than the file (`safety.rs:94-98`) |
| B21 | Posts: the same three modes; Auto schedules project posts at 8.5 or more, 2 a day, 4 h apart, 60 min ahead | DONE | `asterick.toml:313-327`; `ChannelCard.tsx:27-31` |
| B22 | The toggles sit where the plan put them: header, Today, Setup Automation, Setup Accounts | DONE | `PilotHeader.tsx`; `ChannelCard.tsx`; `setup/AutomationSection.tsx` (16 limits in `pilot.ts:80-97`); `setup/AccountsSection.tsx` |
| B23 | Dry run: `[autopilot] dry_run` and `DryHands` at all four press sites | DONE | `mod.rs:1064-1078`; `server/main.rs:172`; `replies.rs:1108`, `:1263`; `posts.rs:766` |
| B24 | The binary backs the database up before a migration | DONE | `store/mod.rs:162-168`; `store/migrations.rs:86` |
| B25 | One additive migration, no table dropped | DONE | `0038_autopilot_safety.sql` |
| B26 | The API contract (`mode`, `limits`, `stop`, `seen`, per-account and per-search `auto`) | DONE | Route table: `/api/autopilot/{channel}/mode`, `/limits`, `/stop`, `/seen`, `/api/authors/{handle}/auto`, `/api/searches/{id}/auto` |

### C. The review's cuts and merges

| # | Review item | What the overrides and the plan made of it | Status | Evidence |
|---|---|---|---|---|
| C1 | Unattended replies: turn off | Kept (override 1), behind the safety layer | DONE | `autopilot/replies.rs` (2,692 lines) |
| C2 | News drafting engine: delete (step 3d) | Entry points cut; the pipeline and "paste a link" kept | DONE | `818f4d4`; no `ingest_loop`, `engine_loop` or `/api/engine/next` left; `today/PasteLink.tsx` |
| C3 | Pairwise reviewer and Full gate: delete (step 3c) | Delete, including the `judge` route | PARTLY | `6406c5f` removed the files. The `judge` route is still there with no caller: `model/mod.rs:104`, `asterick.toml:149-153` (its comment still describes the cut reviewer and `asterick calibrate`), and Settings > Routing still offers it as "Reviewer" (`providers/rules.rs:96`, `ui/src/routing/words.ts:15`) |
| C4 | Posts autopilot gate: shrink | Kept (override 1) | DONE | `autopilot/posts.rs`; the second reader stays |
| C5 | Learning loop: delete (step 3b) | Loop cut; rules, corrections, Sync now kept | DONE | `a943aec`; `setup/VoiceRulesSection.tsx`. Leftovers: the `learn` route has no caller (`rules.rs:93`); the rows `learning.auto` and `learning.every_minutes` are still in the database, unread |
| C6 | Voice corpus and voice tests: delete (step 3e) | Corpus kept; voice check cut; the import loop became a button | DONE | `8e9cc5a`; "Read the folder now" (`VoiceCorpus.tsx:260`) |
| C7 | Remix, format library, home feed: delete (step 3a) | Delete | DONE | `5b30e09`. Leftover: a "Home timeline" fact that can never show (`AccountsSection.tsx:305`, `:332-336`; `api.ts:242`) |
| C8 | Search watch and xAI: delete the schedule | Kept (his decision); crypto results draft-only | PARTLY | Kept: `asterick.toml:214`. The crypto search is live and no longer draft-only (B11, B13) |
| C9 | Weekly thread, week plan, encore, timing | Off by switches; `timing.rs` kept | DONE | `asterick.toml:276-278` |
| C10 | Provider zoo: two routes | Not touched that night (plan) | DONE | As planned. Since then: a routing service (`425ce8b`, `485a3d6`), no Haiku (`621f6b3`), replies on Relay and Gemini only (`asterick.toml:132`) |
| C11 | Step timeline: freeze, then delete | Kept (override 1); the feed moved to Posts as Log | DONE | `posts/Log.tsx`; `StepTimeline.tsx`; `/api/x/trace/{trace_id}` |
| C12 | Freeze everything outside X; no new judge, model, provider, loop or tab for two weeks | Not in the plan | MISSING | 211 commits since the merge of 13 Dec (`54e1d83`), most on chat, Neon, routing and AI Studio; a new judge rule; a new provider. The owner chose this; it is recorded, not a fix item |
| C13 | Merge the judges into code checks plus one model check | Kept as they are (override 1) | DONE | Kept and made stricter: the judge is never weaker than the writer (`providers/strength.rs:35-38`, `replies.rs:655-664`) |
| C14 | Drop dead tables | No drops; "write the drop list into the report for later" (plan b.1) | MISSING | No table was dropped (right). The drop list was never written: not in `overnight-report.md`, not in the sign-off |

### D. The tabs (review Part E and the plan's UI plan)

| # | Item | Status | Evidence |
|---|---|---|---|
| D1 | Three tabs: Today, Posts, Setup | DONE | `XLayout.tsx:24-28` |
| D2 | Header: the state pill and Stop everything, in place of the status line | DONE | `PilotHeader.tsx:81-108`; no `StatusLine` left |
| D3 | Today: the story card with plan, versions, edit, Retry with a reason, schedule | DONE | `today/BuildInPublicSection.tsx:136-140`; `bip/StoryCard.tsx` |
| D4 | Today: the direction box ("what did you ship, what do you want to say") | MISSING | No such input exists. Retry with a reason (`StoryCard.tsx:269`) is still the only place he can say anything, and only after a story exists |
| D5 | Today: Replies with the mode and count, ready drafts (Send, Edit, Write again, Dismiss, How this was made), other fresh posts, paste a link | DONE | `today/RepliesSection.tsx`; `today/ReadyReply.tsx`; `today/PasteLink.tsx` |
| D6 | Today: Your live posts and On X | DONE | `Today.tsx:33-48`; `LivePosts.tsx`; `OnX.tsx` |
| D7 | Today: replies he has not answered on his own posts, each with a draft | MISSING | Not read, not shown |
| D8 | Posts: Scheduled on X, with Cancel | DONE | `posts/Scheduled.tsx:105-113` |
| D9 | Posts: the Log, with a Dry run filter | DONE | `posts/Log.tsx:32`, `:54-57`, `:98` |
| D10 | Posts: medians and the table of every post | DONE | `posts/Numbers.tsx`; `posts/PostTable.tsx` |
| D11 | Posts: this week's followers, verified followers, replies sent and received | PARTLY | Followers and medians only (`Numbers.tsx:46`). No verified followers, no replies sent or received |
| D12 | Posts: story history and the old drafts fold | DONE | `Posts.tsx:63-68`, `:99-131` |
| D13 | Setup in four sections: Automation, Accounts and searches, Voice and rules, Projects | DONE | `Setup.tsx:20-26` |
| D14 | Old paths redirect | DONE | 14 redirects in `App.tsx:77-92` |
| D15 | The palette lists the three tabs; G then X | DONE | `shell/places.ts:9-11` |
| D16 | Shortcuts keep their keys and are on the sheet | DONE | `shell/ShortcutSheet.tsx:17`, `:25-51`; `StoryCard.tsx:386-399` |
| D17 | Every control of the old tabs landed where the plan's table says (9 rows) | DONE | Mode on Today (`ChannelCard.tsx`); limits, pause and Resume in Setup and the header (`AutomationSection.tsx:130-142`, `PilotHeader.tsx:63-70`); read and reach facts in Accounts (`AccountsSection.tsx:300-337`); feed in Posts Log; Projects in Setup; rules, Add a rule and Sync now in Voice and rules; sources, upload and delete in `VoiceCorpus.tsx`; provider keys in `/settings` |
| D18 | Build in public keeps its parts visible (plan, versions and marks, choose, edit, rewrite, Retry, picture, intros, "what could be posted", the day's count and next slot, History) | DONE | `StoryCard.tsx`; `BuildInPublicSection.tsx:76-110`, `:156-216`; `bip/History.tsx`. From source only |
| D19 | The review's six tab cuts (Automation page, news fold, posting bar, daily bars and heat map and Formats, "What it learned" extras, status line) | DONE | Cut, or kept by override 1 as a channel card and Log. No heat map, `FormatsPanel`, `NewsRow` or `DraftNextButton` left in `ui/src/x` |
| D20 | A distinctive look | PARTLY | Its own tokens: warm paper `#fbfaf7`, ink `#1b1a17`, one green accent (`ui/src/styles.css:8-13`); Source Serif 4 for titles and the words he sends, Geist for controls. Against it: components from five libraries plus Tailwind as a guest (`ui/src/kit/`). Not seen by eye since 13 Dec; section 2, question 5 |
| D21 | A mutuals list (review Q4, item 6) | PARTLY | A hand-set "Follows you" switch, mutuals first (`24fecbb`, `AccountsSection.tsx:374-378`). No list of people who answered him, no follow prompt |

### E. The review's automation controls not already in B

| # | Item | Status | Evidence |
|---|---|---|---|
| E1 | Replies can be switched off in one place | DONE | The mode control on Today; `enabled = false` in the file is still the hard off |
| E2 | `press = "schedule"` | DONE | `asterick.toml:313`; a warning shows if a server presses Post (`BuildInPublicSection.tsx:99-105`). The comment at `asterick.toml:295-298` still describes `press = "post"` |
| E3 | Stop the timers that make noise (drafting loop, remix, home feed) | DONE | Cut with C2 and C7 |
| E4 | Off-niche accounts get no automatic reply (review: unwatch; plan: keep them, drafts only) | PARTLY | Still watched. Of the ten the plan set to drafts only, five now have Auto on in the live database (@sama, @OpenAI, @AnthropicAI, @Ledger, @NakavtKO). `auto_reply_any` makes the rest moot |
| E5 | Only `question` and `add`, and `add` only with a fact from his own work | PARTLY | `add`, `take` and `question` go out; there is no "own fact" rule |
| E6 | Stop for the day on a failed press, any reply under 5 views, any X warning | PARTLY | A failed press and a wall pause until Resume (stricter). Low reach needs 3 of 5 and only drops to Draft (looser) |

### F. The brief

| # | Item | Status | Evidence |
|---|---|---|---|
| F1 | Comma keeps `gemini_web` with `thinking` and `aspect_ratio` | DONE | `comma/lib/message-box.ts:22`; `gemini-web.ts:537-560`; `gemini-web-rules.ts:66-67`. The driver grew since 13 Dec, nothing was removed |
| F2 | Gemini web is dormant but intact | PARTLY | Intact, yes. Dormant, no: it is still step 2 of `reply` and `quote` (`asterick.toml:132`, `:134`) and in the chat picker (`:164`). AI Studio has phases 0 to 3 of 7 on main; the cutover (phase 4, migration 0052) has not happened. `scripts/smoke.sh:28-33` already treats Gemini web as dormant |
| F3 | The automation core is kept: autopilot, auto-replies, scheduling, one-tap send, drafting, judges | DONE | `autopilot/replies.rs`, `posts.rs`; `send_for_you` (`replies.rs:1192`); `engine/reply.rs`; `engine/verify.rs` |
| F4 | The kept core produces something | MISSING | Live database: replies on Auto since 13 Dec, 0 sent. Posts on Auto since 13 Dec, 0 drafts made. Section 2, question 1 |
| F5 | Nothing configurable disappears (override 2) | PARTLY | Section 4 lists what was lost |

### G. Changes since 13 Dec that touch the pipeline

| # | Item | Status | Evidence |
|---|---|---|---|
| G1 | Never Haiku; the judge is never weaker than the writer (Opus judges Sonnet) | DONE | `621f6b3`; `asterick.toml:148`; `strength.rs:35-38`; migration 0051. Not seen live |
| G2 | "No judge strong enough": one alert, the reply left for him, a 15-minute wait | DONE | `replies.rs:649`, `:680-687`; `ChannelCard.tsx:161-165`; `PilotHeader.tsx:71-75` |
| G3 | `auto_reply_any` as a switch | PARTLY | Works: `ChannelCard.tsx:173-178`, `server/autopilot.rs:579-612`, `safety.rs:161-163`. Three screens still describe the list as in force, and the switch asks for no confirmation |
| G4 | Quiet-hours message on the Replies card | DONE | `mod.rs:352-372`; `server/autopilot.rs:370-371`; `cardNotice.ts:16-18` |
| G5 | AI Studio in place of Gemini web | PARTLY | Phases 0 to 3 are on main (`62a2eec`..`ad05868`); the routes still name Gemini web |

### Counts

| Table | Done | Partly | Missing |
|---|---|---|---|
| A (5) | 4 | 1 | 0 |
| B (26) | 23 | 3 | 0 |
| C (14) | 10 | 2 | 2 |
| D (21) | 16 | 3 | 2 |
| E (6) | 3 | 3 | 0 |
| F (5) | 2 | 2 | 1 |
| G (5) | 3 | 2 | 0 |
| **All (82)** | **61** | **16** | **5** |

## 2. The six questions

### 1. Is the automation core kept?

In code, yes, all six parts (F3). In effect, no (F4). From the live database, replies channel, 13 and 14 Dec:

| Outcome | Rows | Why |
|---|---|---|
| Sent by autopilot | 0 | |
| Skipped: `judge_strength` | 275 | "the judge fell back to relay:claude:haiku, too weak to check relay:claude:sonnet" |
| Skipped: `worth` | 45 | Not worth a reply |
| Left for him: `approval` | 30 | "its account or search is not on the auto-reply list" |
| Skipped: other checks | 16 | `understood`, `not_sensitive`, `in_niche`, `in_time` |
| Failed | 3 | No provider on the reply route; GLM off |

Note that the commit message of `621f6b3` says 40 replies were lost to the Haiku judge. The log says 269 on 14 Dec alone.

Posts: one story a day was picked and six versions written (13 and 14 Dec), but no row was added to `drafts` since 13 Dec, so Auto had nothing to schedule. Every posts row in `autopilot_log` still has `actor = 'you'`. The story's "number" on both days is a sentence fragment from a commit message, not a number.

### 2. Do the safe defaults exist as UI toggles?

| Control | In the UI | Where | Note |
|---|---|---|---|
| Rate caps (hour, day, per account) | Yes | Setup > Automation > "How much" | Tighten only; 422 above the ceiling |
| Gap | Yes | Setup > Automation > "How far apart" | |
| Quiet hours for sends | Yes | Setup > Automation > "When" | Tighten only |
| Reading hours and cadence | Shown, not editable | Setup > Accounts, the reading line | File only (`[reply_first]`) |
| Kinds | Yes | Setup > Automation > "What Auto may send" | A reaction cannot be ticked |
| Reach and post age | Yes | Setup > Automation > "Which posts" | |
| Niche-only targets | Yes, but without effect now | Setup > Accounts: Auto per account and per search | See below |
| Send any reply that passes | Yes | Today > Replies card | No confirmation; looser than any ceiling |
| Kill switch | Yes | Header, every tab | |
| Dry run | Shown, not editable | Setup > Automation; header link | File only, on purpose |

**How `auto_reply_any` meets niche-only.** It replaces it. `why_not_auto` returns "not on the auto-reply list" only when `!flagged && !auto_reply_any` (`replies.rs:153`), so with the switch on the flag is never the reason. What still holds: the mode, both never-reply checks, 2 an hour, 8 a day, 1 per author, the gap, the sending hours, the kinds, the 30-minute age, the reach, every model check, the judge-strength rule, the pauses and the two fallbacks.

What no longer holds:

- An account he switched off by hand gets automatic replies again (sign-off fix 2 is undone). "Drafts only for this account" can no longer be said; only never-reply is left, and that stops drafts too.
- Posts found by a keyword search are answered automatically. The sign-off called this "the keyword-search auto-reply pattern X's rules forbid" and removed it from the plan.
- The only niche test left is the `in_niche` word list, which counts `crypto`, `bitcoin`, `markets`, `stocks`, `kalshi`, `polymarket`, `trading`, `games` and five big-tech names as his niche (`mod.rs:745-754`).
- The 30 replies that waited on 13 and 14 Dec, which this switch now sends, went to accounts such as @cryptorover, @AshCrypto, @crypto_banter, @CredibleCrypto, @CryptoTice_, @Kalshi. About half are crypto accounts.

The screen disagrees with the code in four places: the Auto confirmation (`ChannelCard.tsx:35`), the "Who gets Auto" link (`RepliesSection.tsx:70`), the Accounts note "only under an account whose Auto switch is on" (`AccountsSection.tsx:88`), and the search note (`:464`). The per-row switches still flip and still say "Drafts only: nothing is sent here by itself" (`:389`, `:553`).

### 3. Were the cuts and merges applied, and was everything moved?

Applied: C2, C5, C6, C7, C9 fully; C3 except the route. Moved: every control in the plan's landing table (D17), every shortcut (D16), every old path (D14). What was lost is in section 4.

### 4. Is Comma's Gemini integration kept?

Yes (F1). It is intact and larger than on 13 Dec. It is not dormant yet (F2): replies and quotes still fall to `comma:gemini-web:Neon` after Sonnet. The smoke script reports a broken Gemini web as INFO, so a real fault on the reply route would pass the smoke check until the cutover.

### 5. Today, Posts, Setup, and is the look distinctive?

The tabs and their controls are there (D1 to D19). Three things the review put on them are not: the direction box (D4), unanswered replies on his own posts (D7), and verified followers (D11).

On the look, from source only: it has a position of its own (paper and ink, one accent, a serif for titles and for the words that go out under his name, no chips, cards only for decisions). That is not the generic dark-dashboard look. Two risks: the parts come from five component libraries, and nobody has looked at the X pages since the 13 Dec fixes (U1 to U9, A-08 to A-14) or at the new "Send any reply that passes" row. I rate it PARTLY until the tester's screenshots are read.

### 6. What Step 4 covered then, and what is untested now

Covered on 13 Dec (`302ab81`, `5b3289c`, click test at `f48cd65`):

- Migration 37 to 38 on a copy, with the auto-backup; the old binary on the migrated copy.
- 17 URLs and two redirects with no console errors.
- The autopilot API: modes, limits (422 above a ceiling), stop, per-account and per-search flags.
- The reply path in dry run: Draft gives `approval` rows; Auto gives one "would have replied" row; 11 named unit tests for the stops.
- Posts scheduling in dry run: one row, no second row.
- The toml key paths against the inventory (120 keys); 10 of 14 setting keys.
- One Gemini call through Comma.
- Twelve click rows: mode switch, the Auto confirmation, Send, Edit and Send, Dismiss, a limit above its ceiling, a per-account switch, Stop everything, the Log's Dry run filter.

Untested now:

| Change since | Commit | What has never been run end to end |
|---|---|---|
| `auto_reply_any` | `72dec5b`, `0337234` | The switch, its storage, "any account" on the card, an unlisted account in Auto, a search-found post in Auto |
| Opus judge, no Haiku, no-judge alert | `621f6b3` | A reply judged by Opus; the alert and the 15-minute wait; a toml with a Haiku step refused; migration 0051 |
| Quiet-hours and "writer down" messages | `621f6b3` | The card outside 09:30 to 22:30; Relay down; quota out |
| Unreadable accounts revived | `0337234` | The 24 "Failed to fetch" accounts coming back; "Temporary: retrying" in Setup |
| Dismiss a pasted-link draft | `0337234` | The click |
| Routing service | `425ce8b`..`8fc72cc` | Tested on a copy (`routing-test.md`), not with the reply path |
| Replies on Relay and Gemini only | `618e780` | The reply route with Relay out of quota: does anything answer |
| Growth pack G1 to G4 | `508f7b7`..`24fecbb` | Has its own live test (`growth-pack-test.md`); the "Follows you" switch was not in the click test |
| Pipeline fixes P1 to P6 | `d935f1c`..`61c402d` | The P7 retest (`retest/p7.py`) was never run |
| UI fixes U1 to U9, A-08 to A-14, Kobra swap | `d8007c6`..`d9a64d1`, `f23d1a0` | No tab-load run, no screenshots |
| Migrations 0039 to 0051 | | Never run on a copy with counts before and after (they have run on the live database, which is at 51) |
| AI Studio phases 0 to 3 | `62a2eec`..`ad05868` | Its own fixtures only; no X path uses it yet |

The saved test configs (`data/test-night/e2e.toml`, `clicks.toml`) name `relay:claude:haiku` on three routes. The current binary refuses such a file, so a tester must make a new one from today's `asterick.toml`.

## 3. Disagreements and questions, answered

### Disagreements

1. **With the build: "the automation core is kept" is true of the code and false of the result.** Two days on Auto sent nothing. I count the code as DONE (F3) and the result as MISSING (F4), because the override's reason was that automation is the point.
2. **With `auto_reply_any` as it stands.** The owner's decision holds; the switch stays. But the cause it treated was wrong. Replies waited because the watch list died on 13 Dec (25 of 28 accounts unreadable) and everything left came from searches. Fixing the list fixes the waiting. Leaving the switch on with a live crypto search sends unattended replies to crypto accounts found by keyword, which is the one pattern both the review and the sign-off singled out. The safest version that still obeys him is in the fix list (items 1 to 3).
3. **With the commit message of `621f6b3`.** It says 40 skipped replies. The log shows 275 across two days.
4. **With `scripts/smoke.sh`.** It calls Gemini web dormant three phases early.
5. **With the plan's own NICHE note.** The plan said the regex matches "crypto" and "markets" and replaced it with a list for that reason. With the list bypassed, the regex is the gate again, unchanged.
6. **With the 13 Dec report's "every control moved".** True of controls. One value was lost later (the Claude budget, section 4) and two routes can still be set though nothing uses them.

### Questions

| Question | Answer | Reason |
|---|---|---|
| Should `auto_reply_any` be removed? | No | It is his switch. Make the screen tell the truth, ask before it turns on, and keep keyword-search posts and off-niche topics from going out alone by fixing the niche word list and pausing the crypto search |
| Should an account he switched off still win when the switch is on? | Yes, but only once "off" can be told from "never set" | Today the flag is one bit, and new accounts start at 0, so honouring 0 would block almost everything. A third state needs a migration; do it only if he asks for "drafts only" back |
| Is the 18-hour fallback at odds with "don't wait for me"? | Yes, and it should stay | It is the only guard against an account running unattended for days. `seen_at` was 01:29 IST on 15 Dec, so Auto drops to Draft at about 19:30 IST unless he opens X Manager. Show that time on the Replies card |
| Should `worth` run on Opus? | No | `worth` reads a stranger's post, not Sonnet's text, so the judge-strength rule does not apply. It runs on the `check` route, which is Opus first (`replies.rs:589-590`, `asterick.toml:148`), once for each post it looks at, with no cap. The comment at `asterick.toml:342` still says "a cheap model" |
| Was the Claude budget for replies lost on purpose? | Folded, not carried | `reply_claude_per_day = 25` became optional `[[providers.caps]]` with none set (`f556fe5`). Replies now use Sonnet and Opus with no limit of their own |
| Is the dead `judge` route harmless? | Mostly | Nothing calls it. But Settings > Routing shows "Reviewer" as a job he can tune, and `asterick.toml:149-153` describes a reviewer that was deleted |
| Did the revive of unreadable accounts work? | Not known | The code is on main (`engine/authors.rs:200`). It runs only inside reading hours with reading on. The database still showed 25 unreadable when read |
| Why did Posts on Auto schedule nothing? | Not known from a read-only look | No draft exists since 13 Dec though versions were written. The tester should read `story_verdicts` for stories 2974 and 2975 |
| Can the look be judged today? | No | No server, no browser. Source says it has a position; screenshots must confirm |

## 4. What configurable was lost

| # | What | Where it went | Lost? |
|---|---|---|---|
| 1 | `[providers.relay] reply_claude_per_day = 25` (P6) | Generic `[[providers.caps]]`, none set (`asterick.toml:78-85`) | **The value is lost.** Replies have no Claude cap |
| 2 | "Drafts only" per account and per search | The switches remain | **Lost in effect** while `auto_reply_any` is on |
| 3 | The learner's schedule (`learning.auto`, `learning.every_minutes`) | Cut with the loop; Sync now stays | Gone on purpose. The two rows remain in `settings`, unread |
| 4 | `home_feed_state`, `remix_last_at`, `learning.studied_at` | Cut with their features | Gone on purpose |
| 5 | Eight toml keys (`engine.*`, `ship_log.remix`, `remix_every_hours`, `home_feed`, `autopilot.posts.per_day`) | Listed under "Removed keys" in `overnight-report.md` | Gone on purpose |
| 6 | "Remix a viral format", "Draft next story" buttons | Cut with their routes | Gone on purpose |
| 7 | Reading cadence and reading hours | Shown in Setup > Accounts | Not lost: file only before and after |
| 8 | Every keyboard shortcut in the inventory (32 rows) | Same keys; on the sheet | Not lost |
| 9 | Every old X path | Redirected | Not lost |

The opposite problem also exists: the `judge` and `learn` routes can still be configured and do nothing.

## 5. Gaps, ranked

| Rank | Gap | Why it ranks here |
|---|---|---|
| 1 | Auto with `auto_reply_any`, a dead watch list and a live crypto search sends keyword-found replies under crypto accounts; four places on screen say otherwise | Account risk, on a live account, switched on now |
| 2 | The kept automation has produced nothing: 0 replies sent in two days of Auto, 0 post drafts since 13 Dec | It is the point of the product, by the owner's own override |
| 3 | No end-to-end run since `f48cd65`: the judge change, the switch, the revive, 13 migrations; the saved test configs no longer start the binary | Every fix for gap 2 is unproven |
| 4 | 25 of 28 watched accounts unreadable since 13 Dec | The cause behind gaps 1 and 2; the fix is coded but not seen |
| 5 | Replies use Opus for `worth` and for judging with no cap; the 25-a-day budget is gone | When the Claude plan runs out, the judge is gone and Auto stops again, now with an alert |
| 6 | Gemini web is on the reply route but the smoke check treats it as dormant | A broken step 2 would go unnoticed |
| 7 | The 18-hour fallback will end Auto each evening he does not open X Manager, and nothing tells him when | Conflicts with "don't wait for me"; reads as a silent stop |
| 8 | The day's story carries a sentence as its "number"; the P7 retest was never run | Likely part of why no post draft appears |
| 9 | Dead configuration: `judge` and `learn` routes, the "Home timeline" fact, stale comments in `asterick.toml` (`:187`, `:290-300`, `:342`) | Misleads him and every later agent |
| 10 | The review's growth features are still missing: direction box, replies on his own posts, verified followers, replies sent and received | What the review said grows the account |
| 11 | The table drop list was never written | Small; blocks a later clean-up |

## 6. Fix list for an implementer

In order. Items 1 to 4 are one small change set; test them before anything else.

1. **Make the screen true about `auto_reply_any`.**
   - `ui/src/x/ChannelCard.tsx`: `AUTO_ASK.replies` reads the switch and says "under any post that passes" when it is on. Turning the switch on opens the same confirmation as Auto does (it is the loosest control in the product).
   - `ui/src/x/today/RepliesSection.tsx:70`, `ui/src/x/setup/AccountsSection.tsx:88`, `:389`, `:464`, `:553`: while the switch is on, say that the Auto column has no effect, and grey the column.
2. **Tighten the niche word list.** `crates/core/src/autopilot/mod.rs:745-754`: remove crypto, markets, trading, stocks, prediction-market names, games and the bare company names; keep AI, models, code, dev tools, local inference, building. Off-niche posts then pass only as a short reaction, and a reaction is never sent alone. This respects "any reply that clears every check": it corrects a check. Update the tests near `mod.rs:1714`.
3. **Take the crypto search out.** Remove it from the seed list (`asterick.toml:226`) and pause row 6 through `PUT /api/searches/6/pause` on the live server with the owner's nod. It brings 42% of all candidates, and each one that is looked at costs a `worth` call.
4. **Confirm the watch list came back.** After the next start inside reading hours, Setup > Accounts must show about 24 more accounts as Reading. If not, read `engine/authors.rs:200` and `store/authors.rs` `revive_temporary_unreadable`: the revive sets `candidate` and relies on `rebalance` to promote. @jmorganca (a 404) should stay unreadable.
5. **Give `worth` a cheaper reader and put a cap back.** `crates/core/src/autopilot/replies.rs:589`: ask Flash first for `worth` (a new purpose, or the `check` route read in reverse for this one call). Add a `[[providers.caps]]` entry in `asterick.toml` for `relay:claude:opus` and `relay:claude:sonnet` on `reply`, `quote` and `check`, starting from the old 25 a day; the owner sets the number.
6. **Show when Auto will fall back.** `crates/server/src/autopilot.rs` (the `GET /api/autopilot` body): add the time `seen_at + 18 h`. `ChannelCard.tsx`: one line on the Replies card while on Auto. Do not remove the guard.
7. **Fix the smoke check.** `scripts/smoke.sh:28-33`: Gemini web health is a failing check while any route in `asterick.toml` names `comma:gemini-web`. It becomes INFO in the same commit as the phase 4 cutover.
8. **Find why no post draft is made.** Read `story_verdicts` for stories 2974 and 2975, then `crates/core/src/shiplog/collect.rs` for how "the number" is chosen (it took a sentence). Run `docs/design/retest/p7.py` once Relay has quota.
9. **Remove the dead configuration.**
   - The `judge` route: `crates/core/src/model/mod.rs:104`, `providers/config.rs:758`, `providers/rules.rs:96`, `providers/presets.rs:119`, `ui/src/routing/words.ts:15`, `asterick.toml:149-153`. A saved route for it needs a small migration, as 0051 did. Do the same check for `learn`.
   - The "Home timeline" fact: `ui/src/x/setup/AccountsSection.tsx:305`, `:332-336`; `feed` in `ui/src/api.ts:242`.
   - Comments in `asterick.toml`: `:187` ("/x/replies"), `:290-300` ("Autopilot tab", "Suggestions", `press = "post"`), `:342` ("a cheap model").
   - Delete the rows `learning.auto` and `learning.every_minutes` in the same migration.
10. **Write the table drop list** into this folder (tables with no reader after the cuts), for a later migration. Take the next free number; 0052 is reserved for the AI Studio cutover.
11. **Later, if the owner wants them:** the direction box above the story (`today/BuildInPublicSection.tsx`, feeding the retry reason path in `engine/pipeline/project.rs`); replies on his own posts under `LivePosts.tsx`; verified followers and replies sent and received in `posts/Numbers.tsx`.

## 7. Test checklist for a Sonnet tester

Run only when the machine has memory. Never click Send, Post or a mode on the live server (8790). Everything below is on a test instance.

### Setup

1. `git status` clean on main; note the commit.
2. Make `data/test-night/audit.toml` from today's `asterick.toml`. Change only: `bind = "127.0.0.1:8791"`, `database = "data/test-night/audit.sqlite"`, `web_dir = "data/test-night/web-audit"`, `[autopilot] dry_run = true`, `[comma] endpoint = "http://127.0.0.1:9/v1/comma/call"`, `[jobs] endpoint = "http://127.0.0.1:9/v1"`. Do not reuse `e2e.toml` or `clicks.toml`: they name Haiku.
3. Copy the database with `VACUUM INTO 'data/test-night/audit.sqlite'` (a file copy is not a backup).
4. Record before: `select max(id) from autopilot_log` on the live database.
5. Build with `-j 2` into its own folder: `cargo build --release -j 2 --target-dir target-audit`. Build the UI into `data/test-night/web-audit`.

### T0. Builds and unit tests

| # | Check | Pass when |
|---|---|---|
| 0.1 | `cargo clippy --workspace --all-targets -j 2 -- -D warnings` | Clean |
| 0.2 | `cargo test --workspace -j 2` | 0 failed; write down the core and server counts (last known: 528 and 27) |
| 0.3 | `cargo test -p asterick-core --lib autopilot` | 0 failed, and these ran: `auto_reply_any_sends_an_unlisted_post_but_keeps_the_other_gates`, `a_stored_auto_reply_any_wins_over_the_file_either_way`, `quiet_hours_stop_a_send`, `the_daily_cap_stops_a_send`, `a_post_by_ramxcodes_never_reaches_compose`, `a_dry_run_writes_the_dry_run_row_and_calls_nothing`, `no_judge_strong_enough_is_one_alert_and_a_wait_not_a_run_of_silent_skips` |
| 0.4 | `ui`: `npx tsc --noEmit`, the node tests, `vite build` | Clean |
| 0.5 | `comma`: `npx vitest run` | 0 failed |
| 0.6 | Script: every `/api/` string in `ui/src` is in the route table | No path missing |

### T1. Start and migrations

| # | Check | Pass when |
|---|---|---|
| 1.1 | Start the audit binary with `audit.toml` | Log says dry run is on; no migration pending (the copy is at 51) |
| 1.2 | Start it on a copy of `data/test-night/e2e.sqlite` (version 38 today; check `pragma user_version` first) with a second toml | "backed up the database before migrating"; `user_version` 51; row counts of `posts`, `autopilot_log`, `niche_authors`, `voice_corpus`, `rules` unchanged; `integrity_check` ok |
| 1.3 | Put `relay:claude:haiku` on one route in a throwaway toml | Refuses to start, and the words say to pick Sonnet or Opus |

### T2. Every tab

| # | Check | Pass when |
|---|---|---|
| 2.1 | Headless Chrome on `/x`, `/x/posts`, `/x/setup#automation`, `#accounts`, `#voice`, `#projects`, `/`, `/projects`, `/skills`, `/settings`, `/jobs`, `/jobs/jobs`, `/jobs/tracker`, `/jobs/runs`, `/jobs/profile` | 0 page errors each (502s from the closed job engine are expected) |
| 2.2 | All 14 old paths in `App.tsx` `X_MOVED` (`:77-92`) | Each ends where the table says |
| 2.3 | Screenshots of Today, Posts and each Setup section at 1440 and 900 px, light and dark | Saved; nothing clipped or overlapping; give them to the reviewer for the "distinctive look" call |
| 2.4 | Setup: change section four times | No crash (the `f48cd65` fault) |

### T3. Header and modes

| # | Check | Pass when |
|---|---|---|
| 3.1 | Header pill | Shows Replies, Posts, Reading and a Dry run link |
| 3.2 | Replies: Off, Draft, Auto | `PUT /api/autopilot/replies/mode` 204 each; Auto asks first and sends nothing until confirmed |
| 3.3 | The Auto confirmation text with "Send any reply that passes" on, then off | The text matches the switch (fails today: fix 1) |
| 3.4 | Stop everything | `POST /api/autopilot/stop` 204; pill says Off, Off, Reading off |
| 3.5 | Posts: Off, Draft, Auto | 204 each; the card says "Scheduled on X at least 60 min ahead" |

### T4. The `auto_reply_any` switch

| # | Check | Pass when |
|---|---|---|
| 4.1 | Turn the switch off | `PUT /api/autopilot/limits {"replies":{"auto_reply_any":false}}` 200; `GET` shows `limits.replies.auto_reply_any: false`; the card loses "any account" |
| 4.2 | Save another limit (Replies a day 4) | 200; `auto_reply_any` is still false after reload |
| 4.3 | Turn it on; restart the server | Still on after the restart |
| 4.4 | With it on, open Setup > Accounts | The notes say the Auto column has no effect (fails today: fix 1) |

### T5. The reply path in dry run

Insert fixtures into the copy only, as `clicks_fixtures.py` did: F1 a watched account with Auto on, F2 a watched account with Auto off, F3 a candidate with `via_search` set to the crypto search, F4 a post by an author on the never-reply list. Open the model endpoints for this section only; three live candidates at most, since each costs Sonnet and Opus calls.

| # | Check | Pass when |
|---|---|---|
| 5.1 | Draft mode, F1 | A `skipped` row with a passed `approval` check; the card is under "Ready to send" |
| 5.2 | Auto, switch off, F1 | A `skipped` row with a passed `dry_run` check: "would have replied under @..." |
| 5.3 | Auto, switch off, F2 | An `approval` row: "its account or search is not on the auto-reply list" |
| 5.4 | Auto, switch on, F2 | A `dry_run` row |
| 5.5 | Auto, switch on, F3 (crypto search) | Record the outcome. After fix 2 it must be a draft or a skip, never a `dry_run` row |
| 5.6 | Auto, F4 | Never reaches compose; no row with a `dry_run` check |
| 5.7 | The model named on the judge step of 5.2 | `relay:claude:opus` when Sonnet wrote; never Haiku, never a Flash-Lite |
| 5.8 | Point the `check` route at a closed port; one pass | One `judge_strength` row, one alert on the Replies card and in the header, "tries again at" 15 minutes later; a second pass inside 15 minutes writes nothing |
| 5.9 | Set "Replies go out until" to a time already past | No `dry_run` row; the card says "Quiet hours until HH:MM: drafts wait" |
| 5.10 | "Replies a day" 1, then two eligible posts | One `dry_run` row; the second pass is idle with "the day's replies are used" |
| 5.11 | Click Send on a ready reply | 502 "Dry run: nothing was sent; would have replied under @..."; one new `dry_run` row |
| 5.12 | Edit, then Send | The row carries the edited text |
| 5.13 | Dismiss with a reason; dismiss a pasted-link draft | 204; `state = 'dismissed'`; the row leaves the list |
| 5.14 | Paste a link | Options appear as draft cards |

### T6. Posts scheduling in dry run

| # | Check | Pass when |
|---|---|---|
| 6.1 | One approved project draft, Posts on Draft | One row "would have scheduled for HH:MM", at least 60 minutes ahead |
| 6.2 | The next pass | No second row |
| 6.3 | Posts on Auto with a news draft | An `approval` row: only project posts go out alone |
| 6.4 | Read `story_verdicts` for stories 2974 and 2975 on the copy | Write down why neither became a draft |

### T7. The moved settings

| # | Where | Check | Pass when |
|---|---|---|---|
| 7.1 | Setup > Automation | All 16 limits of `pilot.ts` `LIMIT_FIELDS` show a value and a bound | Present |
| 7.2 | Setup > Automation | "Replies a day" 50 | Blocked in the UI; the same body by `fetch` gives 422 "must be from 1 to 8" |
| 7.3 | Setup > Automation | A send time outside the ceiling; a kind the file bars | Refused beside the field |
| 7.4 | Setup > Automation | The dry-run sentence; a pause with Resume | Shown |
| 7.5 | Setup > Accounts | The reading switch | A 2xx on `/api/replies/loop`; the pill follows |
| 7.6 | Setup > Accounts | Per account: Auto, Follows you, pin, remove; add a suggested account | Each request 2xx and reads back |
| 7.7 | Setup > Accounts | Never reply to: add and remove | Reads back |
| 7.8 | Setup > Accounts | Searches: add, pause, remove, Auto | Each 2xx and reads back |
| 7.9 | Setup > Accounts | Accounts whose last error is "Failed to fetch" | Come back as Reading or "Temporary: retrying" within a few minutes inside reading hours; @jmorganca stays unreadable |
| 7.10 | Setup > Voice and rules | Rules by kind, Add a rule, edit, archive, Sync now | `POST /api/learning/sync` 2xx; the rule reads back |
| 7.11 | Setup > Voice and rules | Source switches, Upload an export, Read the folder now, delete a line, delete a source | Each 2xx |
| 7.12 | Setup > Projects | "May post" per repo; Sync GitHub now | 2xx |
| 7.13 | `/settings` | Provider keys and models; Routing shows each job; a Haiku step is refused | Present |
| 7.14 | Shortcut sheet (`?`) | Every key listed works on a focused story or reply | Works |
| 7.15 | Script | toml key paths against `overnight-inventory.md` section 2, less the report's removed keys | Only known differences; list any other |

### T8. Gemini and AI Studio

| # | Check | Pass when |
|---|---|---|
| 8.1 | `GET /v1/comma/gemini-status` on the job engine | `paused: false` |
| 8.2 | One `gemini_web` text call with `thinking: "low"` | `ok: true` with text |
| 8.3 | `gemini_web` with a bad `aspect_ratio` | Refused with the list of allowed values (the argument is still checked) |
| 8.4 | `aistudio_health` | `ok: true` |
| 8.5 | `scripts/smoke.sh` | Read the Gemini web line; after fix 7 a failure there fails the script |

### T9. End state

| # | Check | Pass when |
|---|---|---|
| 9.1 | Live `select max(id) from autopilot_log` | Same as before the run |
| 9.2 | Test servers | Stopped by PID; nothing listens on 8791 or 8792 |
| 9.3 | Report | Real output for each row, into `docs/design/` |
