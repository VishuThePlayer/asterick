# Neon: direct to Comma, and much faster

Design only (2026-12-14). For Opus to build. Nothing here is implemented yet.

Two owner decisions:

1. Asterick calls Comma's Gemini directly through the bridge for Neon (chat, tools, Canvas, images, autopilot). Relay keeps its `gemini-web` provider for other projects and as a switchable fallback.
2. Make each request much faster, with as few clicks as possible, and show text as it arrives.

Every safety rule stays (section 8).

## 1. What the code does today

Read from the code, not assumed:

| Concern | Where it lives today |
|---|---|
| Text tool protocol (tools rendered into the prompt, fitted to the web prompt size) | Asterick: `crates/core/src/providers/text_tools.rs`, used in `router.rs` (`is_gemini_web`, `answer_only`, `text_tools::fit`). Relay never had it: `RelayClient::chat_served` refuses tools. |
| Canvas reading, the Canvas text block, image prompt, model and thinking matching, Temporary chat, delete registry, lanes, queue, pacing, backoff, CAPTCHA pause | Comma: `comma/lib/gemini-web.ts`, `gemini-page.ts`, `gemini-web-rules.ts`, `gemini-queue.ts`, `gemini-registry.ts` |
| Shared hourly and daily caps (20 and 40, one count for all clients), input image files, picture files, progress board, status | Bridge: `jobs/apps/api/src/gemini-web.ts`, `app.ts` (`/v1/comma/call`), `bridge.ts` |
| Messages to one prompt (`flatten`), deadline ladder, one-slot semaphore, its own caps and usage, Gemini API stand-in, keeping picture files, `/images/generations` and `/edits`, proxies for progress, health, status, forget | Relay: `C:\coding\relay\src\gemini.rs` |
| Canvas files as fences (`canvas_text`), notes from what Comma did (`gemini_notes`), reply parsing | Asterick: `crates/core/src/providers/relay.rs` |

So Relay is a thin hop for Neon. What Asterick really needs from it is small: `flatten`, the deadline ladder, cancel on drop, and the picture file fetch.

## 2. Architecture decision

**Shared Gemini logic lives in the bridge and Comma (JS). Asterick and Relay are both thin clients of one new bridge endpoint.**

Reasons:

- Both paths already meet at the bridge. It is the only place both can share code without Relay depending on Asterick crates, or Asterick depending on Relay.
- Most of the logic is already in Comma. Only `flatten` and the deadline ladder need to move, and they are small.
- The tool protocol stays in Asterick Rust. It belongs to Asterick's agent loop, and other projects that use Relay do not want it.
- Relay stays a plain OpenAI-compatible endpoint for other projects. Its only dependency stays the bridge URL, as today.

What this does not buy: removing the Relay hop saves only milliseconds. The direct path is worth doing for streaming, cancel, one deadline ladder and fewer moving parts. The speed comes from section 4.

Rejected:

- **Logic in Asterick Rust, Relay imports it.** Makes Relay depend on Asterick.
- **Logic stays in Relay.** Keeps the hop the owner wants removed, and Relay cannot stream today.
- **A shared Rust crate.** Two repos, two build trees, for about 100 lines.

## 3. The API between Asterick (or Relay) and the bridge

New route in `jobs/apps/api/src/app.ts`, with the handler in a new `jobs/apps/api/src/gemini-chat.ts`. Same auth and `GEMINI_CLIENTS` check as `/v1/comma/call`. It uses the same `RequestCaps` instance, `resolveImages`, `geminiDefaults` and `GeminiStatus.observe`. `/v1/comma/call` with `gemini_web` keeps working unchanged.

### Request

`POST /v1/gemini/chat`

```json
{
  "client": "asterick",              // or "asterick-auto", "relay"
  "request_id": "ast-...",           // required for stream and cancel; a repeat is replayed, never typed twice
  "messages": [{ "role": "system|user|assistant", "content": "text or [text, image_url parts]" }],
  "prompt": "...",                   // instead of messages (Relay's legacy shape, images in "images")
  "mode": "text",                    // or "image"
  "model": "Neon", "thinking": "low",
  "images": [], "aspect_ratio": "16:9",
  "canvas": false, "keep_chat": false,
  "priority": "user",                // user | auto | background
  "deadline_ms": 150000,             // the caller's whole budget; the bridge and Comma derive their own
  "stream": true
}
```

- The bridge owns `flattenMessages` (a TS port of Relay's `flatten`, same rules: system first, `User:` and `Assistant:` turns, one user message sent as it is, `image_url` parts become images).
- The bridge owns the ladder: Comma gets `deadline_ms - 10 s`, the bridge waits `deadline_ms`. The client waits `deadline_ms + 10 s`. Callers no longer compute layers.

### Response with `stream: true` (SSE)

| Event | Data | Notes |
|---|---|---|
| `progress` | `{ stage, at, ahead?, running? }` | The stages Comma already reports: queued, opening, typing, sent, answering, drawing, picture-seen, fetching |
| `delta` | `{ seq, text }` | Appended text. Only a stable prefix is sent (see 5) |
| `done` | Today's `gemini_web` result, plus `timings` | `text` is the authoritative full answer; `images` are file names under `/v1/comma/gemini-files/<client>/` |
| `error` | `{ code, message, retry_at?, chat_url?, detail? }` | Same codes as today |

With `stream: false` the reply is one JSON body: `{ ok: true, ...done }` or `{ ok: false, error }`.

### Cancel

- Closing the SSE connection cancels: the bridge calls `gemini_cancel` with the `request_id` (what Relay's `CancelOnDrop` does today).
- Explicit: `POST /v1/gemini/cancel { client, request_id }`.
- A bridge timeout also cancels, as today.

### Bridge to Comma

- New WebSocket message beside `progress`: `{ kind: "partial", request_id, seq, text }` (schema in `jobs/packages/shared/src/agent.ts`, sender in `comma/lib/gemini-progress.ts` and `bridge-client.ts`).
- `ProgressBoard` in `bridge.ts` gets per-request subscribers, so the SSE handler pushes events instead of being polled. `GET /v1/comma/gemini-progress/:id` stays.
- New result field from Comma: `timings` in ms: `{ queued, open, temp, model, thinking, tools, type, send, first_text, answer, read, total }`. Today `paths` holds step labels only, with no times.

## 4. Speed: every step and its likely cost

Sources: the sleeps and wait bounds in `gemini-web.ts` and `gemini-page.ts`, and `relay.out.log` / `relay.err.log`. **The per-step numbers are estimates from the code, not live measurements.** The `timings` field (build step 0) turns them into measurements.

From the Relay logs: 36 logged Neon answers, median 12.9 s, p90 18.8 s, max 36.0 s, including model time. A cluster at 1.3 to 2.0 s is in the same logs; the log line does not say why (replays or Gemini API stand-ins are likely).

| # | Step (function) | What it does | Est. cost today | Change | Est. after |
|---|---|---|---|---|---|
| 1 | Hops: Asterick, Relay, bridge, WebSocket | HTTP and JSON | under 50 ms | Direct to the bridge | under 30 ms |
| 2 | Queue and `Pacer` | Lane wait; 3 s between starts | 0 to 3 s, more when busy | Keep (safety) | same |
| 3 | `revive` | Liveness probe, up to 4 s on a stuck tab | under 0.1 s usually | Keep | same |
| 4 | `newChat` | Sample, click New chat, poll URL at 250 ms, sleep 300, wake, poll composer at 300 ms, dialogs, wait for the picker | 0.8 to 2 s; 4 to 6 s with a page load | Pre-warm: lane A is left on a fresh new chat after each answer | 0.1 s warm |
| 5 | `startTemporary` | Read state, click, poll at 250 ms | 0.3 to 0.8 s | Keep the click; fold the read into one page call | 0.3 s |
| 6 | `chooseModel` | Always opens the picker, reads names, clicks the option, sleeps 400 | 1.0 to 1.8 s | Read the picker label first; skip when it already names the model | 0.05 s when same |
| 7 | `chooseThinking` | Opens the picker again, opens the submenu, reads, maybe clicks, closes | 0.8 to 2 s | Same label read covers the level ("Neon High"); skip when same | 0.05 s when same |
| 8 | `settleTools`, `closeDialogs` | Chip reads, Escape | 0.1 to 0.6 s | Fold reads into the one page call | 0.1 s |
| 9 | `typePrompt` | Script insert, sleep 200, read back. CDP typing only as fallback | 0.3 s; seconds on the fallback | Drop the fixed sleep; fallback uses one `Input.insertText` | 0.1 s |
| 10 | `sendPrompt` | Click, poll "started" at 250 ms | 0.3 to 1 s | Poll at 100 ms | 0.2 to 0.5 s |
| 11 | Chat id wait (normal chats only) | Blocks up to 10 s until the URL has the id, before the watch starts. The id shows 5 to 7 s after send | A 5 to 7 s floor when the answer is shorter than that | Run it beside the watch, not before it | 0 |
| 12 | `watchAnswer` | Model time. Observer plus a 400 ms timer; "done" needs 1.5 s of quiet (6 s if no indicator was ever seen) | model time + 1.5 s | Done sooner on two positive signals (below) | model time + 0.5 s |
| 13 | Read: `geminiRead`, `readCanvas`, picker label, account | Four or more page calls; Canvas opens a panel | 0.1 to 0.3 s; 1 to 3 s with Canvas | One page call for the non-Canvas reads | 0.1 s |
| 14 | Pictures | Fetch in page, save, Relay copies again | 0.5 to 3 s | Asterick reads the bridge file directly | a little less |
| 15 | Cleanup after the answer | Deletes on the lane; the caller does not wait | 0 for this caller; delays the next | Then pre-warm (step 4) | same |

**Expected, to be confirmed by the benchmark:**

- Fixed UI overhead before send: about 4 to 7 s today, about 0.7 to 1.5 s warm with the same model and level.
- After the answer ends: about 1.8 s today, about 0.6 s.
- Short normal-chat answers lose the 5 to 7 s chat id floor.
- A short answer (3 s of model time): about 10 to 13 s today, about 5 s after.
- First visible text: today the whole request time; with streaming about 1 to 2 s after send.

### 4a. Cutting UI steps: verdict on each idea

| Idea | Verdict |
|---|---|
| Skip the picker when already set | **Do.** `picker-current` reads the label with no click. If it names the wanted model and level, skip `chooseModel` and `chooseThinking`. `model_after` still checks after the answer. This removes most clicks. |
| Cache per-tab model and thinking | **Do, as a hint only.** Keep `{ model, thinking, names, at }` per lane. The label read decides; the cache only supplies the names list for `model_not_found` messages. Never trust the cache alone: the page can reset the model. |
| Insert text by DOM or clipboard | **DOM: already done** (`type:script`). **Clipboard: no**, it overwrites the owner's clipboard. Change the CDP fallback to one `Input.insertText`. |
| MutationObserver instead of polling | **Already there** for the watch. Extend it to emit partial text (section 5). Lower the other poll intervals from 250 to 300 ms down to 100 ms. |
| Pre-warm lane A | **Do.** After cleanup, press New chat and leave the tab there. Not while paused, backing off, or with jobs queued. It sends nothing to Gemini and is not counted. |
| Start the next new chat while the previous is read | **No.** One tab cannot do both, and lane B is overflow. Pre-warm after the read gives the same result. |
| Shorter "done" detection | **Do, carefully.** Done when the stop button was seen and is now gone, the answer's action row (copy, rate) is present, and text was quiet for 500 ms. Keep 1.5 s when the action row is not found, and 6 s when no indicator was ever seen. Add the action row to `gemini-selectors.ts` and to the health read. |
| One page call for many reads | **Do.** A new `geminiPrepare` op returns sample, temp state, picker label, account and tool chips together. Each `executeScript` is a round trip; today there are 15 or more before send. |

### 4b. Calling Gemini's own web endpoints from the page: recommendation

**Recommendation: do not build it now. Not even as an opt-in mode.** Revisit only if the benchmark after 4a and 5 still shows more than 3 s of fixed overhead, and then only on a throwaway Google account first.

Honest weighing:

- **Gain is small after 4a.** The overhead left is about 1 to 1.5 s plus pacing. The endpoint path would save about that much. The model time, the pacer and the caps stay either way.
- **Detectability.** A same-origin `fetch` from the page carries the right cookies and origin, so it is not obvious at the network layer. But a real send comes with UI telemetry and page-computed tokens in the request body. A replayed request without the matching telemetry is distinguishable by Google if they look. I cannot tell from outside whether they look.
- **Account risk.** This is the owner's personal Google account. The possible loss (the account) is far larger than the gain (about a second per request). UI driving is already a grey area; calling an internal RPC directly is more clearly outside "the interface provided".
- **Brittleness.** The request is a positional array with a build label, a session token and opaque model ids. It changes without notice. A wrong shape may fail silently or run on the wrong model.
- **What fails.** Canvas, pictures, Temporary chat, the thinking level and the model choice each need separate reverse engineering. The delete registry needs chat ids the UI path gets from the URL. So the UI path would stay for most of Neon's work anyway.
- **Passive variant** (hooking the page's own `fetch` to read the stream): also no. It patches page globals in the MAIN world, and the DOM observer gives the same text.

If it is ever built, the safest form is:

- Off by default; a setting the owner turns on per account.
- Text one-shots only. Canvas, pictures and tool prompts stay on the UI path.
- Capture the page's own last request shape at run time and replay it, never a hard-coded shape.
- Same queue, pacer, caps, CAPTCHA pause and account check.
- Any non-200, unknown shape, or empty parse: fall back to the UI path once, and switch the mode off for the day after 2 failures.

### 4c. Streaming partial answers

Do it. See section 5.

## 5. Streaming design

- **Page side (`gemini-page.ts`).** The watch's observer already fires on changes. Add: at most every 250 ms, when the answer text grew, send `chrome.runtime.sendMessage({ kind: 'gemini-partial', requestId, text })` from the injected function.
- **Service worker (`gemini-web.ts`).** Forward to the bridge sink as `partial`. Partials never fail a request; with no sink they are dropped.
- **Stable prefix.** Rendered markdown is rewritten while it streams. Comma sends only up to the last finished block (the last blank line outside an open fence). `done.text` is authoritative.
- **Asterick.** `CommaClient` emits `ChatEvent::TextDelta` per `delta`. At `done` it emits the remainder. If the final text does not start with what was streamed, it emits a new `ChatEvent::TextReplace(String)` and the UI swaps the message text.
- **Tool prompts.** When the router rendered tools into the prompt (`text == true`), the reply is a tool fence. Text deltas are not shown for those requests unless `text_tools` already hides fences in a stream (Opus: check). Progress still shows.
- **Progress.** `progress` events become chat status lines ("Waiting for a Gemini tab", "Typing", "Answering"). Today only pictures poll progress (`providers/image.rs`).

## 6. Code direction

### Step 0 (first, alone): timings

- `comma/lib/gemini-web.ts`: stamp each step in `attemptOnce` and return `timings`. No behaviour change. This gives the "before" numbers.

### Comma (`C:\coding\asterick\comma\lib`)

- `gemini-page.ts`: `geminiPrepare` op; partial text from the watch; action-row done signal.
- `gemini-web.ts`: label-first model and thinking skip; chat id registration beside the watch; pre-warm in `afterAnswer`; 100 ms polls; `timings`.
- `gemini-selectors.ts`: the answer action row.
- `gemini-progress.ts`, `bridge-client.ts`: the `partial` message.
- `gemini-web-rules.ts`: `caller:relay` defaults to class `background` (may ask for `auto`, never `user`); pure helpers for the stable prefix and the label match, with tests.

### Bridge (`C:\coding\asterick\jobs`)

- `apps/api/src/gemini-chat.ts` (new): `flattenMessages`, the ladder, the SSE handler, cancel on disconnect.
- `apps/api/src/app.ts`: routes `/v1/gemini/chat` and `/v1/gemini/cancel`; same caps, refund and status code paths as `gemini_web` (factor the shared part out of the `/v1/comma/call` branch).
- `apps/api/src/bridge.ts`: `partial` handling and per-request subscribers.
- `packages/shared/src/agent.ts`: schemas.

### Asterick (`C:\coding\asterick\crates`)

- `core/src/providers/comma.rs` (new): `CommaClient` implementing `ModelClient`. Posts to `/v1/gemini/chat` with `stream: true`, maps SSE to `ChatEvent`, cancels by dropping the connection. Typed errors through `ProviderError::from_body` as today.
- `core/src/providers/gemini_reply.rs` (new): move `canvas_text`, `gemini_notes`, `model_base` out of `relay.rs`. Both clients use them.
- `core/src/providers/config.rs`: `Provider::Comma` (`as_str` "comma", cloud, `ToolUse::Text`); `HopSpec` parses `comma:gemini-web:<name>`; a `[comma] bridge` URL (reuse the jobs API address if config already has one).
- `core/src/providers/router.rs`: `is_gemini_web` true for both providers; build `CommaClient` for the new provider; pass `priority` (`user` for chat, `auto` for autopilot) and the request timeout as `deadline_ms`.
- `core/src/providers/image.rs`: draw through `/v1/gemini/chat` with `mode: "image"`; read files from `/v1/comma/gemini-files/asterick/<name>`; progress from the SSE stream.
- `server/src/neon.rs`: health, status and forget go to the bridge directly (`gemini_health`, `/v1/comma/gemini-status`, `gemini_forget`).
- `core/src/providers/mod.rs`: `ChatEvent::TextReplace`.
- `ui/src`: `api.ts`, `chat/parts/notes.ts`, `notices.ts`: accept both step ids; show streamed text and progress lines.

### Relay (`C:\coding\relay\src\gemini.rs`)

Relay must stay simple and self-contained for other projects: a `/v1/chat/completions` call to a `gemini-web` model just works, and they know nothing about Comma.

- Keeps: the endpoint, `flatten`, its own caps and usage, the slot semaphore, the Gemini API stand-in, picture keeping, `/images/*`, `/progress`, health, status, forget.
- Changes: call `/v1/gemini/chat` (non-stream by default). On a 404 from an older bridge, fall back to `/v1/comma/call` as today.
- Defaults for its one-shots: `priority: "background"`, `canvas: false`, `keep_chat: false`. Text one-shots then run in Temporary chat by the existing `useTemporary` rule. A caller may pass `priority: "auto"`.
- Optional, later: real `stream: true` by mapping `delta` events to OpenAI chunks. Today's one-chunk stream stays valid.
- Sharing: Relay gets every Comma and bridge improvement for free. `flatten` exists twice (Rust in Relay, TS in the bridge); one JSON file of test vectors is used by both test suites so they cannot drift.

## 7. Routing changes

- New step id: `comma:gemini-web:<name>`, for example `comma:gemini-web:Neon`. Image route: `comma:gemini-web`.
- `relay:gemini-web:*` stays a valid step. It parses, is `Paced`, and works as today.
- **Defaults** (`config.rs`, `presets.rs`, `rules.rs`, `asterick.toml`): replace `relay:gemini-web:Neon` with `comma:gemini-web:Neon`, and the image default with `comma:gemini-web`.
- **Migration, once, in the store:**
  - saved routing: rewrite each `relay:gemini-web…` step to `comma:gemini-web…` and write a new revision named for the migration, so it can be undone from the revisions list;
  - chat choices (`store/choice.rs` pins): same rewrite;
  - scores (`store/routing.rs`): copy the `relay:gemini-web:Neon` score to the new id;
  - picture rows keep their old `model` text as history.
- **Routing page:** two entries, "Neon, Gemini web (direct)" and "Neon, Gemini web (via Relay)". The Relay one sits under a fallback heading and is not in any default.
- **Fallback, honestly:** inside one route the Relay step is not a useful second try. Both reach the same Comma, the same bridge and the same Google account, so a CAPTCHA, cap or bridge failure fails both. Rules:
  - `rules.rs` warns when one route has both steps;
  - after a `comma:gemini-web` failure the router skips `relay:gemini-web` steps in that turn;
  - the real fallback is a setting, `[neon] via = "comma"` (default) or `"relay"`, which maps the `comma:` step onto `RelayClient`. It is the kill switch if the direct client has a bug.
- The Gemini API stand-in is Relay-only. In Asterick the next route step plays that role, and the footer names who answered.

## 8. Safety rules, unchanged

| Rule | Where it stays |
|---|---|
| No CAPTCHA solving; pause and tell the owner | `CaptchaPause`, `onCaptcha`; the pre-send sample runs before any click, also on a pre-warmed tab |
| Pacing: 3 s between starts; backoff steps | `Pacer`, `Backoff`; not shortened |
| Caps: 20 an hour, 40 a day, one count for all clients | Bridge `RequestCaps`; the new endpoint uses the same instance |
| Account check | `onAccount` on every request, by URL read, also when New chat is skipped |
| Delete only Comma's chats | Registry and probe hash, unchanged; chat id registration only moves beside the watch |
| Lanes and queue | Unchanged; pre-warm takes lane A only when idle with nothing queued, and yields at once |
| Dialogs closed with Escape only; Deep Research never started | Unchanged |

New behaviour that touches safety: pre-warm adds one New chat click per answer. It sends nothing to Gemini. It does not run while paused or backing off.

## 9. Tests

Comma (unit, fake page):

- the label names the model and level: no picker click; a different model: picker opens once; a different level only: submenu path;
- a label the cache disagrees with: the label wins;
- pre-warmed tab: no New chat click; account and CAPTCHA checks still run;
- pre-warm does not run while paused, backing off, or with a queued job;
- chat id that appears after the answer is still registered and deleted;
- done: action row plus 500 ms; no action row: 1.5 s; no indicator: 6 s;
- stable prefix: open fence held back; rewritten text never sent twice;
- partials with no sink do not fail the request; cancel stops partials;
- `caller:relay` is `background` by default and can never be `user`;
- `timings` present and sums to about `total`.

Bridge:

- `flattenMessages` against the shared vectors;
- ladder values; a deadline too small is refused;
- SSE order: progress, delta, done; an error ends the stream;
- client disconnect sends `gemini_cancel`; explicit cancel works;
- caps counted once and refunded for not-attempted codes on the new route;
- a repeated `request_id` replays without a second send;
- `/v1/comma/call` `gemini_web` unchanged (existing contract test).

Asterick:

- `comma:gemini-web:Neon` parses; `is_gemini_web` true for both providers;
- SSE to `ChatEvent`: deltas, `TextReplace` when the final text differs, notes, pictures, Canvas fences;
- dropping the stream closes the connection;
- tools rendered: no text deltas shown; `answer_only` at thinking High unchanged;
- migration rewrites routing, pins and scores, and writes a revision;
- `[neon] via = "relay"` sends the same request through `RelayClient`;
- a route with both steps warns; the router skips the Relay step after a direct failure.

Relay:

- uses `/v1/gemini/chat`; falls back to `/v1/comma/call` on 404;
- sends `priority: "background"` by default;
- stand-in, caps and usage unchanged; `flatten` against the shared vectors.

## 10. Live benchmark plan

At most 10 prompts per run, two runs (before and after), in different hours so each run fits the hourly cap of 20 and both fit the daily cap of 40.

1. Ship step 0 (`timings`) only. Run the 10 prompts: this is "before".
2. Ship sections 4a and 5. Run the same 10 prompts: this is "after".

Prompts, each sent once, 30 s apart, through `comma:gemini-web:Neon`:

| # | Prompt kind | Shows |
|---|---|---|
| 1 to 3 | Short question, thinking low, same model | Warm overhead; picker skip |
| 4 | Short question after a 3 minute gap | Pre-warm holds |
| 5 | Short question, thinking high | One level change |
| 6 | Same as 5 again | Level now cached |
| 7 | About 800 words asked for | Streaming; done detection |
| 8 | A tool-protocol prompt from a real chat turn | Long prompt insert; fence reply |
| 9 | "Use Canvas" for a small HTML page | Canvas read; kept chat |
| 10 | One picture | Image path |

Record per prompt from `timings`: `queued`, pre-send total (`open` to `send`), `first_text`, `answer`, `read`, `total`, clicks made (from `paths`), and for the after run the time from send to the first `delta`.

Report: a before and after table with medians, and whether each expected number in section 4 held.

Stop rules: stop at once on a CAPTCHA, `backoff`, a cap, or `selector_drift`, and report what was measured. No retries to fill the table.

## 11. Build order

1. `timings` (step 0), then the "before" benchmark.
2. Bridge `/v1/gemini/chat` (non-stream), `CommaClient`, `Provider::Comma`, routing migration, `[neon] via`.
3. Comma speed changes (4a).
4. Streaming (5): partials, SSE deltas, UI.
5. Relay moves to the new endpoint with the background default.
6. The "after" benchmark.
