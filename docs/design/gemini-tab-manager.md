# Comma: the Gemini tab manager

Date: 2026-12-14. Design only; no code was changed and Comma was not called. Written for an Opus implementer.
Facts come from `gemini-tabs-research.md` and from reading the code today. Anything marked UNVERIFIED is settled by
the live tests in section 6, which run first.

File shorthand:

| Short | File |
| --- | --- |
| `web` | `comma/lib/gemini-web.ts` |
| `rules` | `comma/lib/gemini-web-rules.ts` |
| `page` | `comma/lib/gemini-page.ts` |
| `sel` | `comma/lib/gemini-selectors.ts` |
| `tabs` | `comma/lib/agent-tabs.ts` |
| `api` | `jobs/apps/api/src/app.ts`, `gemini-web.ts` |

## 0. Decisions in one screen

1. **Tabs: one resident tab, plus one on-demand tab. Never three.** The second opens only when a request would
   otherwise wait, and closes after 2 minutes idle. Most of the day there is exactly one Gemini tab.
2. **Each tab is serial. Concurrency is the number of tabs (at most 2).** One priority queue feeds both.
3. **One-shot requests run in Temporary chat** once test T4 passes; until then (and for Canvas and `keep_chat`) a
   normal chat that Comma deletes after the answer is read. The answer is returned before the delete, not after.
4. **Never navigate a tab that is generating.** One function owns all navigation and refuses in that state. Test T1
   does not relax this; it only decides whether an answer can be recovered after a tab is lost.
5. **Split view: not built.** Edge has no API for its split screen, and a split does not solve the real problem.
6. **Keeping tabs awake: no dedicated window by default.** Tabs stay in the Comma group; the service worker drives the
   watch, so page timer throttling cannot stall a read. A dedicated window is a fallback only if T2 fails.
7. **Never lose an answer:** a restarted service worker resumes watching the tab that is still answering (today it
   reports `lost_after_send`); a CAPTCHA on one tab no longer aborts the read on the other; the result is stored
   before any cleanup starts.

## 1. What exists today (so nothing is redone)

- `SlotPool` (`rules`): 2 slots, 2 waiting, FIFO, a fifth request is refused as `busy`. No priorities.
- `slotTab` (`web`): one background tab per slot, owner `gemini-web:shared:<slot>`, reused, `autoDiscardable:false`,
  revived when discarded. Both tabs stay open for ever once opened.
- Per request: `sweepLeftovers`, New chat (SPA click, page load only as fallback), model, thinking, tools, type, send,
  `watchAnswer` (25 s in-page watches, `wakePage` via CDP between them), read, Canvas, **then `deleteChat`, then the
  result**. So every request pays 2 to 5 s of deletion before the caller sees the answer.
- Chats: `commaGeminiChats` (made, deleted by the owning slot's next sweep; **a chat whose delete fails in the sweep is
  forgotten, so it stays in the owner's history for ever**) and `commaGeminiKept` (20 chats, 7 days).
- `keep_chat` keeps the chat for "Open in Gemini". There is **no way to continue a kept chat**: no `chat_id` argument.
- `request_id`: `RequestLog` (repeat is never typed twice, Cancel), `commaGeminiInFlight` in `storage.session`
  (`started` runs again, `sent` is `lost_after_send`), progress stages to the bridge.
- Pacing: 3 s between starts, backoff 1/2/4/8 min per path, CAPTCHA pause with a one-minute DOM poll.
- Caps live in `api`: 20 per hour, 40 per day, shared by all clients. **This matters for the design: the queue is never
  deep, so the scheduler can be simple.**
- Installed Edge is 159 (folder `159.0.4402.55`), so the Chromium 155 split API may be present. See T3.

## 2. Pool size and policy

### 2.1 How many tabs

| Option | For | Against |
| --- | --- | --- |
| 1 tab | Fewest tabs; simplest; lowest CAPTCHA surface | A user chat waits behind a 60 to 90 s image or Thinking job from autopilot. That breaks "fast" |
| **1 resident + 1 on demand** | One tab almost always; a user chat never waits behind background work; fits under the cap of 4 leaving 2 to 3 for other work | A little more scheduling code |
| 2 always open (today) | Simple | Two idle tabs all day for a load of at most 40 requests a day |
| 3 | Nothing: quota is per account and compute-based, so a third tab adds no capacity | More request bursts (CAPTCHA risk follows request rate), takes 3 of the 4 Comma tabs |

Decision: **lane A (resident) and lane B (on demand)**. `MAX_POOL` stays 2.

- Lane A opens on the first request and is parked on the new-chat page. It closes after 30 minutes idle (a cold start
  costs one page load, about 3 to 5 s). Setting `residentIdleMs`; 0 means never close.
- Lane B opens only when a request is waiting and one of these holds: it is a `user` request; or it has waited more
  than 15 s. It closes 2 minutes after its last request, once its cleanup debt is zero.
- **Low-priority work holds at most one lane.** Autopilot and background requests together never occupy both tabs, so
  a user chat waits for at most its own earlier request.
- The general Comma rule (at most 4 Comma-opened tabs, being built in parallel): Gemini has **1 tab guaranteed and 2 at
  most**. Lane A is exempt from "close when done". Lane B asks the general budget for a lease; if the budget is full,
  lane B does not open and the request simply waits for lane A. The contract needed from that work is two calls:
  `tabBudget.tryLease('gemini')` returning a release function or null, and an `onPressure` callback so an idle lane B
  can be closed early. Names are theirs to choose.

### 2.2 The queue

One queue in the service worker's memory, in front of both lanes. It replaces `SlotPool.acquire`.

- **Priority classes:** `user` (0), `auto` (1), `background` (2). Default by caller: `caller:asterick` and
  `caller:relay` are `user`, `caller:asterick-auto` is `auto`. A new optional argument `priority` may only lower it.
  Health, models, snapshot and cleanup jobs are `background`.
- **Order:** lowest class first, FIFO inside a class. **Aging:** a request that waited 60 s moves up one class, so
  background work cannot starve.
- **Conversation lock:** two turns for the same `chat_id` never run at once; the second waits even if a lane is free.
- **Affinity:** a turn for chat X prefers the lane already showing chat X (no navigation).
- **Size:** 6 waiting in all, of which at most 3 below `user`. Past that: `busy`, with `retry_after_ms` (the sum of the
  moving average answer time per mode for what is ahead).
- **Timeouts:** a deadline counts from arrival (as today). A queued request whose remaining time falls under 30 s is
  failed as `timeout` with `sent: false`, and nothing is typed. `api` refunds the cap for `sent: false` failures.
- **Cancel:** a queued request leaves the queue at once; a running one behaves as today.
- **`request_id` link:** unchanged contract. A repeat of a queued or running id joins the first run. Progress stage
  `queued` is re-sent whenever `ahead` changes, so the UI's "2 ahead" counts down.
- **Pacing:** the 3 s start gap stays, plus 0 to 1.5 s random jitter. Cleanup clicks are not request starts and are not
  paced, but never overlap a start on the same tab. Backoff and caps are unchanged.
- **Not persisted.** When the service worker dies, the bridge socket drops, the caller gets `comma_offline` and repeats
  with the same `request_id`; the in-flight record (section 3.5) decides what happens. A persisted queue would only
  hold promises nobody is waiting on.

### 2.3 Keeping tabs awake

Facts: hidden tabs get 1 timer wake per second, then one per minute after 5 minutes hidden with chained timers;
network streaming is not throttled; `autoDiscardable:false` stops discarding only; a minimized or fully covered window
counts as hidden on Windows. Comma already sends `Page.setWebLifecycleState active` and focus emulation over CDP.

Decision, in order:

1. **The watch is driven by the service worker, not by page timers.** Today one `executeScript` waits up to 25 s inside
   the page on a MutationObserver plus a page timer; under intensive throttling that timer can fire a minute late. Change
   `watchAnswer` to race each in-page watch against a 30 s timer in the service worker, and on a late return fall back to
   plain `sample()` polls every 1 s. A sample is a fresh script run and needs no page timer. "Quiet for 1.5 s" is then
   measured by the service worker's clock from two samples with equal text.
2. Keep `autoDiscardable:false`, `wakePage` before every watch round, and `revive`. Also treat `tab.frozen === true`
   (Chrome 132 and later) like discarded: wake, and reload only if a sample still fails.
3. One manual step for the owner, shown once in the side panel: add `gemini.google.com` to Edge's "Never put these
   sites to sleep" (`edge://settings/system`). An extension cannot set it.
4. **No dedicated window by default.** It is a second window on his screen, and a covered window is hidden anyway. If
   T2 shows incomplete or badly slowed answers even after step 1, add setting `geminiWindow: 'own'`: both lanes in one
   small normal window (480 by 360, opened `focused:false`, never minimized by Comma). No audio tricks, ever.

## 3. Chat lifecycle

### 3.1 Which kind of chat a request gets

| Request | Chat | Why |
| --- | --- | --- |
| text, no Canvas, no `keep_chat` | **Temporary** (once T4 passes) | Nothing lands in history; nothing to delete |
| image | Temporary if T4 shows pictures work there; else normal and deleted | Same |
| `canvas: true` | Temporary only if T4 shows Canvas works there; else normal. A Canvas chat is kept 7 days as today | "Open in Gemini" needs a URL |
| `keep_chat` or `chat_id` | Normal, registered as a conversation | It must be reopened by URL |
| Temporary mode could not be confirmed | Normal and deleted, note `temp:unavailable` | Never guess |

Setting `commaGeminiConfig.temp`: `off` (default until T4 passes), `auto`.

Rules for Temporary chat:

- Turn it on after New chat, then **confirm it** (the marker, section 5.3) before typing. Not confirmed: fall back to a
  normal chat for this request. Three fallbacks in a row is `selector_drift` for `temp-toggle`, loud, as in `sel`.
- **The leak guard:** if a chat id appears in the URL after sending in "temporary" mode, the mode did not hold. The id
  is registered and deleted like any normal chat, with note `temp:leaked`. So a broken toggle can never fill his history.
- Whether New chat leaves Temporary mode, and whether the toggle survives a reload, is recorded by T4. Until known, the
  code reads the marker every time and never assumes.
- Cost accepted: a Temporary chat has no URL, so it cannot be kept ("Open in Gemini" after `image_unreadable`) and
  cannot be recovered after the tab is lost. For `image_unreadable` in Temporary mode: retry the fetch twice, then fail
  without `chatUrl`.

### 3.2 The chat registry

One store replaces `commaGeminiChats` and `commaGeminiKept`: `commaGeminiRegistry`, a map by chat id (section 5.2).
A chat enters it at the moment its id first appears in a tab Comma was driving, right after Comma's own send from a
new-chat page. **Nothing else ever enters it, and only chats in it are ever deleted.** Not his own chats, not a chat he
opened in a pool tab, not an id passed in by a caller that the registry does not know.

States: `live` (being answered) -> `done` (answer read, to delete) -> `deleted` (tombstone, 24 h); or `kept` (Canvas,
image, 7 days) and `conversation` (`keep_chat`, 7 days since last turn); `delete_failed` (given up, on the list for
him); `frozen` (account changed, never touched automatically).

### 3.3 Deleting, safely

Order of a normal one-shot: read answer, fetch images, read Canvas, **store the result, return it to the caller**, then
delete. The lane stays busy during cleanup.

- **Cleanup debt:** if no request waits, delete at once (the tab is still on that chat, so no navigation). If a request
  waits, defer: the lane takes the next request first. Debt is capped at 3 chats or 2 minutes per lane; after that a
  cleanup job enters the queue as `background` (with aging). An idle lane always pays its debt before it closes.
- **Checks before the Delete click**, all must hold, else nothing is clicked and the chat becomes `delete_failed` with
  reason `suspect`:
  1. the id is in the registry, state `done` or expired, same `/u/N`, and the account label matches the one recorded;
  2. the tab's URL is `/u/N/app/<id>`;
  3. the page's first user turn matches the stored `probeHash` (a hash of the first 24 normalized characters of the
     prompt Comma typed; the prompt itself is not stored);
  4. the menu button pressed is the one inside the sidebar row that holds the link to that id (`moreFor`, as today);
  5. the confirm dialog's text says it deletes a chat (as today), and only its Delete button is pressed.
- **Success** means: the sidebar no longer lists the id and the tab left the chat. Then state `deleted`, kept as a
  tombstone for 24 h.
- **Retry:** a failed delete is retried after 1 min, 10 min, 1 h (three tries, each from an idle lane). Then
  `delete_failed`. **A failed sweep no longer forgets the chat** (fixes today's leak).
- **The kept list for him:** `gemini_status` gains `cleanup: { pending, failed: [{ id, url, reason, since }] }`. The side
  panel shows "3 Gemini chats to delete by hand" with links. A daily alarm retries the failed ones once.
- **Backlog brake:** with more than 20 chats pending or failed, `auto` and `background` requests are refused as
  `cleanup_backlog`. User chat continues: an answer matters more than a tidy list.

### 3.4 `keep_chat` conversations

Today a kept chat cannot be continued. Add it:

- `keep_chat: true` returns `kept_chat_id` (as today) and registers a `conversation` with `turns`, `lastAnswerHash`,
  `lastPromptHash`.
- New argument `chat_id`: continue that conversation. Only an id in the registry with state `conversation` is accepted
  (`bad_args` otherwise).
- **Conversations belong to no tab.** Any lane opens any chat. The scheduler prefers the lane already on it.
- **Switching in:** if the lane shows the chat, nothing. Else click the chat's own sidebar link (SPA, no reload). Else
  `tabs.update({ url: /u/N/app/<id> })` (a page load, logged `load:open-chat`).
- **The history drift check**, before typing anything:

  | The page shows | Action |
  | --- | --- |
  | same turn count, same last answer hash | type the turn |
  | more turns than recorded (he continued it himself) | type the turn; note `history:ahead`; record the new count |
  | fewer turns, or a different last answer | type nothing; fail `chat_changed` |
  | redirect to new chat, or "chat not found" | type nothing; fail `chat_gone`; state `deleted` |

  On `chat_changed` and `chat_gone` the caller starts a new chat and sends its own transcript. Asterick already holds
  the transcript, so a conversation is an optimisation, never the only copy.
- **Coming back / parking:** after a conversation turn the lane stays on that chat (the next turn is instant). A
  one-shot on that lane just presses New chat. Model and thinking are set per turn as today; the tool chips are settled
  per turn as today.
- Limits: 20 conversations and kept chats together, 7 days since last use; then `done` and deleted. `gemini_forget`
  works on any registry id in `kept`, `conversation` or `delete_failed`.

### 3.5 Never lose an answer

- In-flight records move from `storage.session` to `storage.local` (`commaGeminiInFlight`, 15 min life), because
  session storage is cleared when the extension reloads. Each holds: `id`, `phase`, `lane`, `tabId`, `chatId`, `temp`,
  `probeHash`, `baseline` (answers on the page before the send), `at`, and the result when done and small.
- **Resume after a service-worker restart (new).** A repeat of an id in phase `sent`: if `tabId` still exists, and its
  URL is the recorded chat (or, for Temporary, it has not navigated and its last user turn matches `probeHash`), then
  the tab is still holding the answer: watch from `baseline` and read it. Only when that check fails is it
  `lost_after_send` (or recovery by URL, below).
- **Recovery by URL (only if T1 passes).** Normal chat, tab gone: open `/u/N/app/<chatId>` in a lane, wait for
  streaming to end, check `probeHash`, read the last answer. Used for: tab closed mid-answer, Edge restart mid-answer.
- The result is stored (`phase: done`) before cleanup, before the lane is released.
- A CAPTCHA pause stops new sends, navigation and cleanup. **A lane that is already answering and is not itself blocked
  keeps being read** (reading the DOM sends nothing). Today `watchAnswer` throws `captcha_paused` on every slot.
- The same id is still never typed twice. Recovery only reads.

## 4. Mid-generation navigation

Unknown whether an answer survives leaving. So:

- Each lane has a state: `closed`, `idle`, `preparing`, `generating`, `reading`, `cleanup`. `generating` starts at the
  send click and ends when the watch returns.
- One function, `steer(lane, target)`, is the only place that calls `tabs.update({url})`, presses New chat, or clicks a
  sidebar link. It throws if the lane is `generating` or `reading`. A test asserts no other call site exists (grep).
- Leaving a `generating` tab is allowed in exactly one case: the request has already failed for good (timeout,
  cancel). Then: press Stop, wait 2 s, and continue to cleanup.
- **T1 does not unlock "send, leave, serve another, come back".** With 40 requests a day and a second lane, the gain is
  nil and the risk is a lost answer. T1 only unlocks recovery by URL (3.5).

## 5. Code direction

### 5.1 Files

- New `comma/lib/gemini-queue.ts` (pure, clock injected): `GeminiQueue`, `laneFor`, `shouldOpenLaneB`, `agedClass`.
- New `comma/lib/gemini-registry.ts` (pure): registry transitions, `deletable`, `nextDeleteAt`, `tombstoneReturned`,
  `driftVerdict`, `migrateV1`.
- `web`: lanes replace slots; `steer`; `startChat` (temp or normal); `openConversation`; `cleanup`; `resume`;
  `reconcile` (on service-worker start).
- `page` and `sel`: the new controls and ops in 5.3.
- `rules`: `SlotPool` and `sweepCandidates` go; `MAX_WAITING` goes; new codes `chat_changed`, `chat_gone`,
  `cleanup_backlog`, `tab_taken`.

### 5.2 State

```ts
// memory
type LaneState = 'closed' | 'idle' | 'preparing' | 'generating' | 'reading' | 'cleanup';
type Lane = { id: 'A' | 'B'; owner: string;            // 'gemini-web:shared:0' | ':1' (unchanged, so tabs are adopted)
  tabId: number | null; state: LaneState; chatId: string; temp: boolean;
  job: string;                                         // request_id or internal job id
  debt: string[];                                      // chat ids to delete on this lane
  lastUsed: number; release: (() => void) | null };    // lease from the general tab budget (B only)
type Job = { id: string; kind: 'request' | 'cleanup' | 'health' | 'models' | 'snapshot';
  cls: 0 | 1 | 2; arrived: number; deadlineAt: number; chatId: string; user: number; mode: GeminiMode;
  start: (lane: Lane) => Promise<void>; cancel: () => void };

// storage.local
commaGeminiSchema: 2
commaGeminiConfig: { temp: 'off' | 'auto'; lanes: 1 | 2; window: 'group' | 'own'; residentIdleMs: number }
commaGeminiRegistry: Record<string, ChatRecord>        // newest 200; tombstones dropped after 24 h
type ChatRecord = { id: string; user: number; account: string;   // account label when created
  state: 'live' | 'done' | 'kept' | 'conversation' | 'deleted' | 'delete_failed' | 'frozen';
  reason: '' | 'canvas' | 'image' | 'caller' | 'suspect' | 'drift' | 'returned' | 'account';
  requestId: string; probeHash: string; createdAt: number; lastUsedAt: number;
  turns: number; lastPromptHash: string; lastAnswerHash: string;
  deleteTries: number; nextDeleteAt: number; failedStep: '' | 'entry' | 'more' | 'menu' | 'dialog' | 'gone' };
commaGeminiInFlight: InFlight[]                         // section 3.5; newest 20, 15 min
commaGeminiPause                                        // unchanged
```

### 5.3 Selectors (all in `sel`, each with fallbacks, each reporting which candidate matched)

Every candidate below except the ones already in the code is **UNVERIFIED** and must be confirmed against a fixture
captured from the live page (T4 and T1 record the real labels) before it ships.

| Control | Candidates, in order | Used for |
| --- | --- | --- |
| `temp-toggle` | `button` named `^temporary chat$`; `a` named `temporary chat`; `[data-test-id*="temp" i]` | turn Temporary on |
| `temp-marker` | toggle with `aria-pressed="true"`; an element named or reading `temporary chat` inside the chat area; `[class*="temporary" i]` | confirm it is on. Two signals wanted; one is `temp:weak` and counts as not confirmed |
| `sidebar-toggle` | `button` named `main menu|expand menu|open sidebar`; `[data-test-id="side-nav-menu-button"]` | a collapsed sidebar hides the chat rows |
| `chat-row` | `a[href$="/app/<id>"]` (today's `chatLink`); its `closest('[data-test-id="conversation"], .conversation')` | find exactly one chat |
| `chat-more` | in that row, `button` with aria-label `more options for <title>` (today); in that row, `[data-test-id="actions-menu-button"]` | open its menu |
| `menu-delete` | menu item named `^delete$` (today); `[data-test-id="delete-button"]` | |
| `delete-dialog` | dialog whose text matches `delete chat` (today) | must be this dialog and no other |
| `dialog-delete` | in that dialog, `button` named `^delete$` (today); `[data-test-id="confirm-button"]` | |
| `user-turn` | `user-query`; `[data-test-id="user-query"]`; `.query-text` | `probeHash`, turn count |
| `chat-missing` | URL back on `/app` after opening a chat URL; notice matching `couldn.t (find|load|open).*(chat|conversation)` | `chat_gone` |
| `stop` | exists | leaving a failed generation |

New `geminiAct` ops: `temp-state`, `turns` (count, first and last user turn text cut to 24 characters, last answer
hash), `chats-listed` (takes a list of ids, returns the ones in the sidebar; one call checks all tombstones).

**Drift detection for deletion:** every failed delete records `failedStep`. Three different chats failing at the same
step in a row is `cleanup_drift`: `gemini_status.selector_drift` names the step, one notification is raised, per-request
deletes stop (they would only cost time), and one chat is tried per hour until one succeeds. Chats wait as `done`.
With Temporary chat on, almost nothing piles up in the meantime.
`gemini_health` adds `temp-toggle` and `sidebar-toggle` to the idle checks, and `chat-more` when a Comma chat is listed.

### 5.4 Functions (`web`)

```ts
enqueue(job): Promise<Lane>                 // replaces pool.acquire; reports 'queued' with ahead/running
pump(): void                                // on enqueue, release, lane close, pause end: assign jobs to lanes
openLane(lane, user, log): Promise<number>  // slotTab + keepTab + revive; lane B takes a budget lease first
closeIdleLanes(): Promise<void>             // alarm, 1 min: B after 2 min, A after residentIdleMs; debt first
steer(lane, target, log): Promise<void>     // target: 'new' | { chat: id } ; the only navigation; refuses mid-answer
startChat(lane, args, log, notes): Promise<{ temp: boolean; baseline: number }>   // New chat, then Temporary if wanted and confirmed
openConversation(lane, record, log): Promise<'ok' | 'ahead'>   // steer + driftVerdict; throws chat_changed | chat_gone
runRequest(lane, job, args, ...)            // today's attemptOnce, minus deletion, plus registry updates
finish(lane, result)                        // store 'done' with result, resolve the caller, then cleanup or debt
cleanup(lane, log): Promise<void>           // pay debt: deleteChat with the five checks; tombstone check
deleteChat(lane, record, log): Promise<DeleteOutcome>   // { ok } | { ok: false, step }
resume(inFlight): Promise<Result | null>    // 3.5: watch the tab that still holds the answer
recoverByUrl(inFlight): Promise<Result | null>   // behind config; only if T1 passes
reconcile(): Promise<void>                  // service-worker start: adopt lane tabs, migrate, mark stale 'live' chats
```

Small speed wins to take while there: skip opening the model picker when `picker-current` already names the wanted
model and no thinking level is asked; return before delete (3.3); lane affinity (3.4).

### 5.5 Migration from the current pool

1. `reconcile` runs `migrateV1` once (`commaGeminiSchema` absent): every `commaGeminiChats` entry becomes `done` with
   empty `probeHash` (check 3 is skipped only for these migrated records, which were already delete-only-ours); every
   `commaGeminiKept` entry becomes `kept` with its `at` and reason. Old keys are removed after the write succeeds.
2. Lane owners keep the slot owner strings, so the two open tabs are adopted as A and B; B then closes when idle.
3. The `pool` argument stays accepted: 1 means "lane A only for this call", 2 is the default.
4. Order of work, each step shippable alone:
   - P1 queue, priorities, lanes, result before delete, service-worker-driven watch, resume after restart, pause fix;
   - P2 registry, the five checks, tombstones, retries, the failed list, `cleanup_drift`;
   - P3 Temporary chat (needs T4);
   - P4 `chat_id` conversations;
   - P5 recovery by URL (needs T1), dedicated window (only if T2 fails).

### 5.6 Tests and fixtures

Pure (`gemini-queue.test.ts`, `gemini-registry.test.ts`, fake clock):

- user before auto before background; FIFO inside a class; aging after 60 s; low priority never holds both lanes;
- lane B opens for a waiting user request, and after 15 s for others; not when the budget lease is refused;
- conversation lock; affinity picks the lane already on the chat;
- queue full gives `busy` with `retry_after_ms`; a deadline that cannot be met fails with `sent: false`;
- cancel while queued types nothing; a repeat id joins the first run;
- registry: only `done` and expired are deletable; a `frozen`, `kept`, `conversation` or unknown id never is;
  retry times 1 min, 10 min, 1 h, then `delete_failed`; a tombstone seen in the sidebar goes back to `done` at most 3
  times, then `delete_failed: returned`; three failures at one step is `cleanup_drift`;
- `driftVerdict`: same, ahead, changed, gone;
- `migrateV1` from the two old keys.

Flow (`gemini-flow.test.ts`, `gemini-fake-page.ts`, `fake-chrome.ts`):

- the caller's promise resolves before the first delete click;
- `steer` throws while `generating`; no other call site navigates;
- Temporary confirmed: no chat id, nothing registered; not confirmed: normal chat plus `temp:unavailable`; a chat id
  after a "temporary" send is registered and deleted (`temp:leaked`);
- delete refuses on: URL mismatch, probe mismatch, wrong dialog, account label changed;
- a failed delete is not forgotten;
- service-worker restart in phase `sent` with the tab still answering: the answer is returned, nothing typed again;
- a CAPTCHA on lane B while lane A answers: A's answer is returned, nothing new is sent;
- pool tab removed while idle: reopened on the next request; removed while generating: `lost_after_send` (or recovered
  with the config on);
- a pool tab that is active and focused in his window is not taken;
- lane B closes after 2 min idle and only after its debt is paid.

Fixtures to capture (personal parts blanked, as `gemini_snapshot` does): `gemini-temp-off.html`, `gemini-temp-on.html`,
`gemini-temp-answer.html`, `gemini-sidebar.html` (two Comma chats and one other), `gemini-sidebar-collapsed.html`,
`gemini-delete-dialog.html`, `gemini-other-dialog.html`, `gemini-chat-gone.html`, `gemini-conversation-3-turns.html`,
`gemini-wrong-account.html` (exists). `gemini-menu.html` exists.

## 6. Live tests to run first

For a Sonnet tester. Rules for all four:

- Call form: `curl -s -m <seconds> 127.0.0.1:8787/v1/comma/call -H "x-asterick: 1" -H "content-type: application/json"
  --data-binary '{"tool":"<tool>","client":"asterick","args":{...}}'`. Argument names of the generic tools are in
  `jobs/packages/shared/src/agent.ts`.
- First call `gemini_status`. If `paused` is true: stop, report.
- **Never solve a CAPTCHA.** If any page shows "unusual traffic", a CAPTCHA or a sign-in page: click nothing, stop all
  tests, report which step.
- At most 8 Gemini prompts in the whole run (T1 3, T2 3, T4 2), at least 20 s apart. The ones typed through generic
  tools are not counted by the bridge caps: count them by hand.
- T1 and T4 use one tab the tester opens itself (`open_tab`), not the pool tabs. Close it at the end.
- Report raw observations (labels, URLs with ids shortened, times), not conclusions only.

### T3. Does `chrome.tabs.createSplit` exist in Edge (0 prompts, do first)

There is no Comma tool that evaluates code in the extension. Two ways:

1. Ask the owner: `edge://extensions`, Comma, "service worker", Console, paste
   `[typeof chrome.tabs.createSplit, typeof chrome.tabs.unsplit, navigator.userAgent]`.
2. Or have Opus add `split_api: typeof chrome.tabs.createSplit === 'function'` to `gemini_status` (it reads no page),
   then call `gemini_status`.

Report the three values. This test does not block anything: the decision in section 7 is "no split" either way.

### T4. Temporary chat: does it start, and do Canvas and pictures work in it (2 prompts)

1. `open_tab` `https://gemini.google.com/u/1/app`. `get_page_text`: the prompt box is there.
2. `find` "Temporary chat". If not found, open the sidebar ("Main menu") and look again. Not found: report and stop.
   Record its role, exact accessible name, `aria-pressed`, any `data-test-id`, and where it sits.
3. Click it. Record: the URL (any change, any query parameter), every visible sign that the mode is on (exact text),
   the toggle's `aria-pressed` now, the prompt box placeholder.
4. Without sending: open "Tools" and list the items (Canvas? Create image?). Open the upload menu: is it enabled? Open
   the model picker: can a model be chosen? Close each with Escape.
5. Prompt 1: pick Canvas if listed, type `Create a single-file HTML page that shows a digital clock. Use Canvas.`,
   press Enter (if a click on Send is refused, pass `intent: "submit"`). When done record: did a Canvas panel open, the
   URL (is there a chat id?), any new sidebar entry.
6. Press "New chat". Record: is Temporary still on? If not, turn it on again.
7. Prompt 2: `Create an image of a red bicycle on a white background.` Record: did a picture appear, how long.
8. Press "New chat", then `navigate` to `https://gemini.google.com/u/1/app` (a reload). Record: is Temporary still on
   after reload, and does the sidebar list anything from prompts 1 and 2.

Pass for text: steps 2, 3 give a toggle and a marker, and step 8 shows no history entry. Canvas and pictures are
recorded as yes or no each; they set the table in 3.1.

### T1. Leave and return mid-generation (3 prompts)

Same tab, Temporary off. For each variant: type
`Write a 900-word story about a lighthouse keeper. End with the exact line END-<X>7.`, press Enter, `wait` 4 s,
`tabs_list` and record the chat URL (it must hold `/app/<id>`), and confirm it is still writing (a Stop button).

- **A (in-page leave):** click "New chat". `wait` 60 s (six waits of 10). Type nothing.
- **B (page load leave):** `navigate` to `https://gemini.google.com/u/1/app`. `wait` 60 s.
- **C (tab gone):** `close_tab`. `wait` 60 s. `open_tab` again.

Then for each: `navigate` to the recorded chat URL, `get_page_text`. Record: is the answer there, does it end with the
END line, is there a "stopped" or error notice, roughly how many words.

Cleanup: for these three chat ids only, in the sidebar: its "More options" button, Delete, Delete. If a step is not
found, do not improvise: list the three URLs in the report for the owner.

Pass (unlocks recovery by URL): B and C both complete with the END line. A is reported for interest.

### T2. Throttling when Edge is hidden: completeness and timing (3 prompts)

Uses the real pipeline. Call `gemini_web` with
`{"prompt":"Write a 600-word story about a night train. End with the exact line END-T2<x>.","request_id":"t2-<x>","deadline_ms":180000}`
and time the curl. From each reply record: wall time, `queued_ms`, text length, whether the END line is present,
`chat_deleted`, `notes`, `paths`.

- **a (baseline):** Edge visible, some other tab in front.
- **b (minimized):** run `powershell -c "(New-Object -ComObject Shell.Application).MinimizeAll()"`, then call at once.
  Afterwards `powershell -c "(New-Object -ComObject Shell.Application).UndoMinimizeAll()"`.
- **c (minimized for 6 minutes):** minimize all, wait 6 minutes with no Gemini call (past the 5-minute intensive
  throttling mark), then call. Restore afterwards.

Pass: b and c have the END line, text length within 25% of a, wall time under 1.5 times a, and no
`stream-indicator:absent` note or `timeout`. Fail: build 2.3 step 1 first and run again; still failing: the dedicated
window.

## 7. Split view: decided against

- Edge's split screen has no extension API. `chrome.tabs.createSplit` is Chrome 155's API for Chrome's split; Edge 159
  may or may not expose it (T3), and if it does it may not drive Edge's own feature.
- What a split would buy: two Gemini panes both visible, so neither throttled. But that only holds while that tab is in
  front in a visible window, which is exactly when he is looking at it. In the background a split tab is as hidden as
  any other.
- It costs his screen, and section 2.3 step 1 removes the dependence on visibility anyway.
- It does not reduce the tab count in `chrome.tabs` terms either: Chrome's split is two tabs shown side by side.

So: no code. `gemini_status` may report `split_api` for the record.

## 8. Failure modes

| Failure | Detected by | What happens |
| --- | --- | --- |
| A deleted chat comes back (sync lag, undo, the delete did not take) | Each request's start runs one `chats-listed` call over the 24 h tombstones | Back to `done`, deleted again in idle time; after 3 returns `delete_failed: returned`, on his list |
| Wrong account: Google steers `/u/1` to another account | `onAccount` (today) | `wrong_account`, nothing typed. No cleanup runs on that tab |
| Account order changed (he signed out and in; `/u/1` is someone else) | The account label differs from the one stored in the chat records | Those records become `frozen: account`: never deleted automatically, listed for him. New requests proceed only if the label matches the one set for Neon, else `wrong_account` |
| Signed out | `loginNeeded` (today) | `not_logged_in`; queued requests fail at once with the same code (no pile-up); cleanup stops; the next request probes again, at most one probe per 30 s |
| CAPTCHA | `blocked` (today) | Pause as today. Queued, unsent requests fail `captcha_paused`. Nothing is navigated, opened or deleted. **A lane already answering and not itself blocked is still read.** Resume by the existing one-minute DOM poll; debt is paid after resume |
| He closes a pool tab, idle | `tabs.onRemoved` | Lane `closed`; its debt moves to the other lane; reopened on demand |
| He closes a pool tab, mid-answer | `tabs.onRemoved` while `generating` | Normal chat and T1 passed: recover by URL on the other lane. Otherwise `lost_after_send`, with `chatUrl` when there is one. Never typed again |
| He uses a pool tab himself (types, navigates) | `tabs.onUpdated` URL change Comma did not make; or at lane pick time the tab is active in a focused window | The lane lets go of the tab (`tab_taken` if mid-request; nothing of his is touched); it opens a fresh tab on the next request. A chat he opened there was never in the registry, so it cannot be deleted |
| Edge restart | `reconcile` on start; tabs may be restored unloaded | Lanes adopt their tabs by owner and `revive`. `live` chats older than 15 min become `done`. In-flight `sent` records: recover by URL if allowed, else `lost_after_send`. Temporary requests in flight are lost and say so |
| Extension reload or service-worker death mid-queue | The bridge socket drops; the caller repeats with the same id | Queued (`started`): run fresh. `sent` and the tab still holds it: `resume` reads the answer. `done`: replayed from the record. In-flight records are in `storage.local` so a reload does not erase them. Debt and retry times live in the registry, so cleanup continues |
| Deletion selector drifts | `failedStep`, three chats in a row at one step | `cleanup_drift` in status plus one notification; per-request deletes stop; one try per hour; chats wait as `done`; past 20 the backlog brake applies. Temporary chat keeps most traffic out of history meanwhile |
| Temporary toggle drifts | Marker not confirmed three times in a row | `selector_drift: temp-toggle`; requests fall back to normal and delete, noted `temp:unavailable` |
| Temporary mode silently off | A chat id appears after the send | Registered and deleted; `temp:leaked`; three in a row turns `temp` off and reports it |
| Delete dialog is some other dialog | Its text does not match | Escape only (as `closeDialogs`); `failedStep: dialog`; never a click |
| Sidebar collapsed or the chat not listed yet | `chat-row` not found | Press `sidebar-toggle`, wait up to 12 s; then `failedStep: entry` and the retry schedule |
| The answer outlives the deadline | The watch budget ends while still streaming | `timeout` to the caller; Stop is pressed; the chat goes to `done`. Not kept unless `keep_chat` |
| Tab frozen or discarded by Edge | `tab.discarded`, `tab.frozen`, a sample that does not return | Wake over CDP; reload only when idle or when the request has not been sent. A `generating` tab is never reloaded: it is polled until the deadline |
| The general tab budget is full | The lease is refused | Lane B does not open; the request waits for lane A; `queued` progress shows it |
| Storage write fails or the registry is corrupt | A read that does not parse | Treat as empty **for deleting** (so nothing is deleted on bad data) and report `registry_reset` in status |

## 9. Open after the tests

- T4: is Temporary allowed for images and Canvas (table 3.1), and does it persist across New chat and reload.
- T1: turn on `recoverByUrl` or leave it off.
- T2: is 2.3 step 1 enough, or is the dedicated window needed.
- Whether a Canvas chat should still be kept 7 days now that history cleanliness is the goal. Suggested: keep, since
  "Open in Gemini" is the only way back to a Canvas, but count it in the 20.
