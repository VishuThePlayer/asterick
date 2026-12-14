# Neon hardening and Canvas artifacts

Date: 2026-12-14. Design only; no code was changed. Written for an Opus implementer.

Neon is Gemini web driven in the owner's Edge: Asterick chat -> Relay (`gemini-web:Neon`) -> jobs API
(`/v1/comma/call`) -> Comma `gemini_web` -> gemini.google.com. Tools are emulated in text
(`crates/core/src/providers/text_tools.rs`).

File shorthand used below:

| Short | File |
| --- | --- |
| `web` | `comma/lib/gemini-web.ts` |
| `page` | `comma/lib/gemini-page.ts` |
| `rules` | `comma/lib/gemini-web-rules.ts` |
| `api` | `jobs/apps/api/src/app.ts`, `gemini-web.ts`, `bridge.ts` |
| `relay` | `C:\coding\relay\src\gemini.rs`, `gemini_api.rs`, `config.rs` |
| `client` | `crates/core/src/providers/relay.rs` |
| `router` | `crates/core/src/providers/router.rs` |
| `tt` | `crates/core/src/providers/text_tools.rs` |

## 0. What is already in flight (do not redo)

The `fix/neon-tools` worktree (`C:\coding\asterick-neontools`) is fixing chat 20: why Low called no tools, a
no-Canvas instruction in tool mode, Canvas code pulled into a code block, false-claim detection with one nudge,
the no-folder note with Pick-a-folder, and the High-means-no-tools hint. This document assumes those land and
builds on them: section 1 covers every other failure, section 2 turns "Canvas code in a code block" into a real
artifact with preview and save.

Selectors for Canvas in this document are **not verified against the live page** (no browser was driven for this
design). Phase 0 is capturing real fixtures; treat every Canvas selector here as a candidate list.

## 1. Failure modes of the whole Neon path

Status: **OK** handled, **Part** partly handled, **Miss** not handled.

### 1.1 The six gaps that matter most

1. **The timeouts are upside down.** Asterick gives Relay 200 s (`crates/core/src/providers/config.rs:215`).
   Comma can take about 260 s worst case (setup, then a 170 s watch at `web:394`, then deleting the chat), the
   jobs API waits 240 s (`api gemini-web.ts:11`), Relay waits 250 s for the bridge after up to 300 s in its own
   queue (`relay config.rs:63-64`, `gemini.rs:262`). So Asterick gives up first, moves to the next step or the
   user retries, while Gemini is still answering the first prompt. Nothing can cancel a running call.
2. **A Relay that is not running is reported as GLM.** `crates/core/src/model/mod.rs:257-263` turns every
   connection failure into "The local model (GLM) is not running", whichever provider was called.
   `failure_words` knows better (`router:118-120`) but only feeds the trace note; a pinned Neon chat returns the
   raw error (`router:1096`).
3. **A cut-off answer is returned as complete.** "Done" is: stop button gone and the text still for 1.5 s
   (`page:65`). Relay always says `finish_reason: "stop"` (`relay gemini.rs:408`), so the cut-off handling in
   `tt:337-349` never runs for Neon. If the stop button's label drifts, `streaming` is always false (`page:38`)
   and every answer is cut at its first 1.5 s pause, silently.
4. **The wrong Google account is not noticed.** The tab is sent to `/u/1/app` (`rules:36`, `web:114`), but the
   URL is not checked again after the load. If Google redirects to `/u/0` the request runs there.
5. **Comma failures are silently answered by the Gemini API.** Every code except four may be stood in for
   (`relay gemini_api.rs:23`), including `not_logged_in`, `captcha`, `timeout` and "extension not connected".
   Only the model label changes; the user is not told to sign in or start Comma. Also the offline text says
   "Chrome" (`api bridge.ts:56`); the browser is Edge.
6. **Canvas, pictures and prompt size are dropped or refused.** Canvas content is never read (`page:91` skips
   every `button`, and the Canvas chip is one). Pictures Gemini makes in a chat are read by Comma (`web:405`)
   and dropped by Relay's chat reply (`relay gemini.rs:400-410`). A prompt over 30,000 characters is refused
   as `bad_args` (`rules:30`), a 400 that does not fall back (`router:153`), and nothing in Asterick budgets
   the flattened transcript plus tool results to that number.

### 1.2 The table

| # | Failure | Detection today | Handling today | Status | Add | What the user sees (target) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Signed out | `loginNeeded` (`page:41`); thrown at `web:119`, `web:395`; notice text (`rules:59`) | 502 from Relay (`relay gemini.rs:42`), then the API stands in. The path also backs off 1 to 8 min (`rules:147`), so after signing in the user is still refused (`web:313-317`) | Part | Code `not_logged_in` never stands in and never backs off by time; the next call re-checks the page. Error carries `action: "sign_in"` | Card: "Gemini is signed out in Edge. Sign in, then Retry." Buttons: Open Gemini, Retry |
| 2 | Account switched (`/u/1` became `/u/0`) | None | Runs on the wrong account | Miss | After load, require the path to start `/u/{user}/`; else `wrong_account`. Read the account label from the account button and return `account` in the result; optional expected email in config | Card: "Edge is on a different Google account (x@...). Switch to account 1 or change the Neon account in Settings." |
| 3 | CAPTCHA / unusual traffic | `blocked` (`page:44`) | Global pause kept in storage, tab raised, one notification, DOM-only poll each minute, nothing reloaded (`web:285-299`, `web:360-378`); 503, not counted (`relay gemini.rs:39`, `:134`); status endpoint (`api app.ts:325`) | OK | Keep exactly this: never solve, never evade, never reload. Add: no silent stand-in unless the chat allows it, and the chat shows the pause | Banner in the chat: "Gemini needs you: tick the check in the Gemini tab." It clears itself when the check is done |
| 4 | Rate limit / quota notice | Notice regex (`rules:60`) when no answer came (`page:66`) or after (`web:400`) | `quota`, 429 (`relay gemini.rs:37`), "rate limited" (`router:110`), next step on a route | Part | Quota text also appears **inside** the answer area and as a silent downgrade to another model: read `picker-current` after the answer and return `model_after`; a mismatch is `model_downgraded`. Parse "resets at" into `retry_at` | "Neon's limit is reached until 6:40 pm. Answered by <next model>." or a wait chip when pinned |
| 5 | Model missing from the picker | `matchModel` fails (`web:147`), locked entries skipped (`page:220`) | `model_not_found` with the names available (`rules:87`), 404, no stand-in | Part | A pinned chat shows the raw JSON body (`crates/core/src/model/mod.rs:269`). Parse Relay's `{error:{code,message}}` in `client:105-110` into a typed error | "Gemini has no model 'Neon' today. Available: Fast, Thinking. Pick one." with the names as buttons |
| 6 | Thinking level not applied | `chooseThinking` returns false (`web:160-181`); reported as `thinking_set` (`web:416`, `relay gemini.rs:311`) | Asterick never reads `gemini` (`client:155-162`). The no-tools-at-High decision uses the level asked for, not the one set (`router:738-743`) | Miss | Carry `thinking_set` to a `ChatEvent::Note`; the model chip shows the real level | Small note under the answer: "Thinking: High was not available; Gemini used its default." |
| 7 | Empty answer | Needs `textLength > 0` to finish (`page:65`), so an empty answer waits out 170 s | `timeout`; Relay "empty answer" (`relay gemini.rs:374`); `client:156-159` | Part | New code `empty`: answered, not streaming, no text, no Canvas, no picture for 10 s. One automatic retry in a new chat (the first never produced text) | "Gemini answered with nothing. Trying once more." then a plain error with Retry |
| 8 | Cut-off or "stopped" answer | None | Partial text returned as complete (gap 3) | Miss | Detect: a response-level error element, "stopped"/"something went wrong" text in the last response, a regenerate-only footer, or an odd number of fences. Return `finish: "length"`; Relay sets `finish_reason: "length"`; then `tt:337-349` already asks for a shorter tool block | "The answer was cut off." with Continue (re-asks with the transcript so far) |
| 9 | Very long answer | Whole DOM of the last response is read (`page:80-126`); no scrolling needed today | Works while the page keeps the whole answer in the DOM. Input side: 30,000-character cap (`rules:30`) | Part | If the stream indicator was never seen during a watch, use a 6 s quiet time instead of 1.5 s and add note `stream-indicator:absent`. Budget the prompt in Asterick (row 16) | Nothing when it works; the selector-drift banner (row 17) when the indicator is gone |
| 10 | Canvas / immersive document | None; the chip is skipped (`page:91`) | The prose "I created X, click Preview" comes back alone | Miss | Section 2 | Artifact card with Code, Preview, Save to folder, Open in Gemini |
| 11 | Pictures or media in the answer | Pictures read (`page:121-125`, `web:405-411`), saved by the jobs API (`api gemini-web.ts:189`) | Dropped in chat replies (`relay gemini.rs:400-410`). Video and audio are not looked for | Miss | Relay returns `message.images` (its own `/v1/files` URLs); Asterick shows an image part. Video/audio: detect the element and return a note, not the bytes | The picture inline. For video: "Gemini made a video. Open in Gemini." |
| 12 | Deep Research, other tools, promos and dialogs | None | A "Start research" plan card reads as a finished answer; a modal over the page becomes `no_composer` (`web:117-120`) or failed clicks | Miss | Before typing: read the composer's active tool chips and switch off any not asked for; close known dialogs with Escape only (never accept terms on the user's behalf). After the answer: a plan/confirm card is `needs_confirmation`, not an answer | "Gemini opened Deep Research instead of answering. Neon switched it off and asked again." or, for a terms dialog, "Gemini is showing a notice. Open the tab and close it." |
| 13a | Tab discarded or crashed | `executeScript` throws; `web:439` | `failed`, path backs off a minute (`web:302-310`) | Part | Mark slot tabs `autoDiscardable: false`. Before the prompt is sent, one reload-and-retry is safe; after it is sent, never resend: report `lost_after_send` | Before send: nothing (it recovers). After: "The Gemini tab closed mid-answer. Retry?" |
| 13b | Edge closed or Comma disconnected | No socket (`api bridge.ts:56`); pending calls resolved on close (`api bridge.ts:40`) | Text error with code `failed`, then the API stands in | Part | Typed code `comma_offline`, wording says Edge, `action: "start_comma"`. No stand-in by default for a pinned Neon chat | "Comma is not connected. Open Edge (the Comma side panel), then Retry." |
| 13c | Service worker restarts mid-call | Socket drop resolves the call as "Extension disconnected." | Pool, pacer, backoff and model cache are in memory and reset (`web:20-23`, `:36`); the CAPTCHA pause and the made-chat list survive (`web:24-29`, `:44-47`); the orphan chat is swept on the next call (`web:268-273`) | Part | Keep the in-flight request id and phase in `storage.session`; on start, report the outcome of the interrupted id as `lost_after_send` or `not_sent` so a retry knows whether it duplicates | Same as 13a |
| 14 | Pool busy or queued | `SlotPool` (`rules:97-115`), `busy` (`web:327`); Relay semaphore (`relay gemini.rs:262-266`) | 503, not counted (`relay gemini.rs:134`); the wait is invisible and Asterick times out first | Part | Fix the ladder (row 15). Return `queued_ms`; emit a "queued" note while waiting | Wait line: "Neon is busy (2 running). You are next." |
| 15 | Slow answer / timeout | Watch limit 170 s (`web:394`); layered timeouts | See gap 1; `timeout` backs the path off (`rules:147`) and the API may answer the same prompt a second time | Miss | One budget `deadline_ms` set by Asterick and passed down; each layer above adds 10 s: Comma B, jobs API B+10, Relay bridge B+20, Asterick B+queue+30. Add `gemini_cancel(request_id)`; Relay calls it when its caller goes away. A timeout of a High answer does not back off | Live wait line with the elapsed time and Stop. On the limit: "Gemini is still thinking after 4 min. Keep waiting / Stop." |
| 16a | Malformed tool fence | `block` returns `Bad` (`tt:377-438`) | An error result goes back to the model (test `tt:572`) | OK | None | A tool row marked failed; the model retries |
| 16b | Tool call inside prose, relabelled fence | Tags and a bare object (`tt:26-27`), any fence label naming a known tool, Gemini's "Code snippet" caption (`tt:164-166`, `:466`) | Read as calls | OK | If Gemini renders the block as a paragraph, `page:86-119` rewrites `*`, `_` and whitespace before `tt` sees it. Add a fixture for a call rendered as prose with smart quotes | None |
| 16c | Several calls | `MAX_CALLS = 8` (`tt:23`, `:360`) | Extra calls dropped silently | Part | Tell the model in the next result that calls 9+ were not run | None |
| 16d | Tool results too long | None in `render` (`tt:128-141`) | Whole prompt refused at 30,000 characters (`rules:30`) as a 400 | Miss | Give the hop a `prompt_chars` limit (Neon: 28,000). Render in order: protocol, last user turn, newest results in full, older results cut to a head and tail with "[... n characters left out; read the file again for more]", oldest turns summarised. Raise Comma's cap only after testing what the composer accepts | A meter note: "Older tool output was shortened to fit Gemini." |
| 17 | Gemini's DOM changes | Indirect only: `no_composer` (`web:117-120`), "picker could not be read" (`web:470`), `paths` shows script or CDP (`web:416`) | Fails or, worse, degrades silently (gap 3) | Miss | Section 1.3 | Banner: "Gemini's page changed: <what broke>. Neon is degraded." with a link to the health report |
| 18 | Relay down | Connection error | Blamed on GLM (gap 2) | Miss | New `ModelError::Down { what, hint }` that falls back; `try_hop` builds it from the hop's provider. Text: "Relay is not running (127.0.0.1:<port>). Start it from Settings -> System." | That sentence, with a Start Relay button if Settings can start it |
| 19 | Duplicate sends on retry | None | `sendPrompt` tries script, CDP click, then Enter, each after only 3-4 s (`web:230-246`); an empty prompt box makes a second send unlikely but it is not checked. Above it: the Asterick timeout and the API stand-in can each produce a second answer | Miss | Check `composer-text` is still the prompt before each further send path. `request_id` from Asterick through Relay to Comma; Comma keeps the last 20 ids with phase and result, so a repeat returns the stored result or "still running" instead of typing again | Nothing: a retry of a finished request is instant |
| 20 | History drift, `keep_chat` | Not needed today: every request is a new chat (`web:381`) holding the whole flattened transcript (`relay gemini.rs:147-185`), deleted afterwards (`web:413`) | Asterick is the only history, so there is no drift. Relay's chat path never sends `keep_chat` (`relay gemini.rs:290`). As read, a kept chat is also recorded as made (`web:393`), never forgotten on success (`web:413-414`), so the next request in that slot sweeps it (`web:268-273`, `:341`): "kept" means "until the next call". Confirm with a test | Part | Stay stateless. Do not continue Gemini chats across turns. Chats kept for "Open in Gemini" go in a separate kept list the sweep skips, at most 20, 7 days, removable from the card | "Open in Gemini" works for a week; after that the button says the chat was cleaned up |

### 1.3 Selector drift: detect it and degrade loudly

1. **One table.** Move every selector and label regex from `page` into `comma/lib/gemini-selectors.ts`: a named
   list of candidates per control (`composer`, `send`, `stop`, `response`, `picker`, `model-item`,
   `thinking-item`, `notice`, `canvas-chip`, `canvas-panel`, ...). Page functions take the table as an argument
   (an injected function cannot import).
2. **A health probe.** New tool `gemini_health`: on an idle slot tab it only reads the page and returns, per
   control, which candidate matched or `missing`. It types nothing and sends nothing, so it costs no quota. Run
   it on the first request after a service-worker start and at most once every 6 hours.
3. **Evidence during real requests.** Each request returns `notes`: `stream-indicator:absent`,
   `response:fallback-selector`, `send:cdp-enter`, `thinking:absent`, `canvas:unread`. Three requests in a row
   with the same degraded note raise `selector_drift` in the status endpoint.
4. **Loud, not clever.** A missing required control (`composer`, `send`, `response`) fails fast with
   `selector_drift` naming the control, in seconds, not after a 170 s timeout. A missing optional control
   (`stop`, `thinking`, Canvas) continues with the safer behaviour (longer quiet time, no level, no artifact)
   and says so in `notes`.
5. **Refresh path.** A dev command saves the current page as a fixture (scripts and personal text stripped) into
   `comma/lib/fixtures/`, so a drift fix is: capture, add a failing test, extend the candidate list.

### 1.4 Typed errors end to end

Today a code survives only as far as Relay's status. Carry it to the chat:

- Relay error body: `{ "error": { "code", "message", "action", "retry_at" } }` with `action` one of `sign_in`,
  `captcha`, `allow_site`, `start_comma`, `start_relay`, `pick_model`, `wait`.
- `client:105-110`: parse that body into `ModelError::Provider { code, message, action, retry_at }`.
- `falls_back`: `Provider` errors fall back on a route unless the chat is pinned to Neon; a pinned chat shows
  the action card.
- Stand-in by the Gemini API: for chat, Asterick sends `"fallback": false` (`relay gemini.rs:371` already honours
  it) when the chat is pinned to Neon; routes keep the stand-in, and the reply says who answered.

## 2. Canvas as a feature: artifacts

### 2.1 Decisions

- **The artifact is an Asterick concept, not a Gemini one.** An artifact is a titled set of files from one
  answer. Gemini Canvas is one source; a fenced multi-file answer from any model is the other. Sonnet, GLM and
  the rest get the same card, so the feature is not Neon-only. **Yes, other models must produce it**, and they
  ship first because their extraction is plain text.
- **Canvas extraction is a rescue first, a mode second.** Gemini opens Canvas on its own for UI tasks (that is
  chat 20). So Comma must be able to read it whatever the prompt said. Asking for Canvas on purpose comes
  after the extraction is proven on the live page.
- **Preview runs in a frame with its own response headers**, not in the app's origin, with no network by default.
- **Save is a tool call.** It goes through the same permission path as `write_file`; there is no side door.

### 2.2 Artifact mode or tool mode

A composer chip next to the mode chip: **Build: Auto | Artifact | Files**.

| | Artifact mode | Tool (Files) mode |
| --- | --- | --- |
| Best for | "Make me a page / component / chart / small game", a first draft, a thing to look at | Changing an existing project, several steps, running commands or tests |
| Needs a folder | No | Yes |
| Neon cost | One Gemini request | One slow web round trip per tool step, against the hourly allowance |
| Thinking High | Works (no tools needed) | Not available by design (`router:738-743`) |
| Truth on disk | Nothing until Save | Files are written as it goes |
| Prompt | "Answer with complete files" (Canvas allowed for Neon) | Tool protocol plus the no-Canvas line |

Auto picks Artifact when there is no working folder, or thinking is High, or the request is a self-contained
UI ask; otherwise Files. The false-claim check from the in-flight fix stays on in both modes: "I created X" with
no artifact and no tool call is still a false claim.

This gives High a way to deliver code at last: at High, Neon cannot write files, but it can return an artifact
the user saves with one click.

### 2.3 Comma: reading a Canvas

New result fields from `gemini_web` (the jobs API already passes unknown fields through, `api gemini-web.ts:190`):

```json
{
  "text": "...",
  "artifacts": [{
    "id": "c-<chat id>-<n>", "title": "HelloAnimated", "kind": "react",
    "files": [{ "path": "HelloAnimated.jsx", "language": "jsx", "content": "..." }],
    "entry": "HelloAnimated.jsx", "source": "gemini-canvas", "complete": true, "read_by": "monaco"
  }],
  "canvas": { "found": 1, "read": 1 },
  "kept_chat_id": "abc", "account": 1, "finish": "stop", "notes": []
}
```

Functions (all in `page`, driven from `web` after `watchAnswer` and before the chat is deleted, `web:398-413`):

| Function | Does |
| --- | --- |
| `geminiCanvasList()` | Finds Canvas chips in the last response: candidates `immersive-entry-chip`, `[data-test-id*="immersive"]`, a button whose accessible name starts "Open" and sits in the response. Returns index, title, and a kind hint (code or document). Also says whether a panel is already open |
| `geminiCanvasOpen(index)` | Clicks the chip (script, then CDP through the existing `press`), waits for the panel: candidates `immersive-panel`, `code-immersive-panel`, a side region containing an editor |
| `geminiCanvasRead()` | Reads title, language and full content, by the first method that works (below). For a code Canvas it selects the Code tab first |
| `geminiCanvasClose()` | Closes the panel so the next request starts clean |
| `GeminiSample.canvasBusy` | True while the panel is still being written, so `geminiWatch` does not call the answer done while the Canvas streams (`page:65`) |

Reading the content, in order:

1. **Editor model, main world.** The code editor virtualises lines, so the DOM holds only what is on screen.
   Run a main-world script (`chrome.scripting.executeScript({ world: 'MAIN' })`) that reads the editor's models
   (`monaco.editor.getModels()` if the global exists) and returns the value and language id. `read_by: "monaco"`.
2. **The panel's own Copy button, captured.** In the main world, wrap `navigator.clipboard.writeText` and
   `write` for one call, click Copy, take the string, restore the functions. The real clipboard is not touched.
   `read_by: "copy"`.
3. **Scroll harvest.** Scroll the editor and collect lines by their top offset. Slow and fragile:
   `complete: false` if the line count cannot be confirmed. `read_by: "scroll"`.
4. **Documents** (a text Canvas): walk the panel's content with the same markdown walker as `geminiRead`
   (`page:86-119`); the file is `<title>.md`.

Rules:

- Multi-file: one Canvas holds one file as far as is known; an answer can hold several chips. Each chip is one
  artifact file; chips from the same answer are grouped into one artifact when there are several, with `entry`
  the HTML file or the first JSX file. If a Canvas ever shows a file tree, read each tab the same way.
- Updated later: requests are stateless (row 20), so an update arrives as a new answer with a Canvas of the same
  title. Asterick matches on session and title or path and stores it as the next version of the same artifact.
- Canvas found but unreadable: return `canvas: { found: 1, read: 0 }` and note `canvas:unread`. Asterick then
  shows a card with only "Open in Gemini" and asks once for the code as fenced files (the nudge from the
  in-flight fix). Never return the "click Preview" prose alone.
- "Open in Gemini" needs the chat to exist: when an artifact was read, the chat is not deleted; it goes on the
  kept list (row 20) and `kept_chat_id` is returned. The link is `chatUrl(user, id)` (`rules:51`).
- Limits: 512 KB per file, 20 files, 2 MB per answer. Over that: the first part, `complete: false`.
- Forcing Canvas on purpose (phase 5): a `canvas: true` argument. Comma looks for a Canvas entry in the
  composer's tools menu, selects it, and reports `canvas_set`. If there is no such control, the prompt asks for
  it in words. Never required for the feature to work.

### 2.4 Relay: how artifacts travel

Structured, next to the text, never inside it:

```json
{
  "choices": [{ "index": 0, "finish_reason": "stop",
    "message": { "role": "assistant", "content": "Here is the page.",
                 "artifacts": [ { "id": "...", "title": "...", "kind": "react", "files": [ ... ],
                                  "entry": "...", "source": "gemini-canvas", "complete": true } ],
                 "images": ["/v1/files/<name>.png"] } }],
  "provider": "gemini-web:Neon",
  "gemini": { "model": "Neon", "model_after": "Neon", "thinking": "low", "thinking_set": true,
              "account": 1, "chat_id": "abc", "chat_url": "https://gemini.google.com/u/1/app/abc",
              "canvas": { "found": 1, "read": 1 }, "queued_ms": 0, "notes": [] }
}
```

- `Answer` (`relay gemini.rs:62-69`) gains `artifacts: Value`, `finish: String`, and the wider `gemini` object;
  `gemini_ask` copies them (`relay gemini.rs:308-312`).
- Streaming (`relay gemini.rs:393-404`): one more frame before the stop frame with
  `delta: { "artifacts": [...] }`, and the `gemini` object on the last frame.
- "Empty answer" (`relay gemini.rs:374`) must count an answer with artifacts or pictures as not empty.
- Request side: `request_id`, `deadline_ms`, `artifact: true|false` (maps to the prompt line and later to
  `canvas`), `keep_chat` passed through.
- Relay does not parse or rewrite files. It checks sizes and types only.

### 2.5 Asterick core and server

Types (`crates/core/src/model/mod.rs`):

```rust
pub struct ArtifactFile { pub path: String, pub language: String, pub content: String }
pub struct Artifact {
    pub id: String, pub title: String, pub kind: ArtifactKind, // Html, React, Svg, Markdown, Code
    pub files: Vec<ArtifactFile>, pub entry: Option<String>,
    pub source: ArtifactSource, // GeminiCanvas, Fenced
    pub complete: bool, pub version: u32, pub open_url: Option<String>,
}
pub enum ChatEvent { /* ... */ Artifact(Artifact), Note { code: String, text: String } }
```

- `client:155-181`: `parse` reads `message.artifacts`, `message.images` and `gemini`, and yields `Artifact` and
  `Note` events before `Done`. `finish_reason: "length"` already maps to `FinishReason::Length` (`client:171`).
- New `crates/core/src/artifacts.rs`:
  - `from_fences(text) -> Vec<Artifact>` for every model. A fence is a file when its info string or the line
    before it names a path: `` ```tsx title="src/App.tsx" ``, `` ```html:index.html ``, `**src/App.tsx**`,
    `// File: src/App.tsx`. Two or more files in one answer are one artifact. A single fence with no name is
    an artifact only when it is a whole document: HTML with `<html` or `<!doctype`, an SVG, or JSX with a
    default export, and at least 15 lines. Everything else stays an ordinary code block. Each artifact keeps
    the byte ranges of its fences so the UI can show the card in their place.
  - `safe_path(path)`: forward slashes, no absolute path, no drive letter, no `..`, no Windows reserved names,
    no trailing dot or space, at most 200 characters. A bad path becomes `file-<n>.<ext>`.
  - `as_text(artifact)`: the artifact as named fences, for the next request. This is how a Canvas artifact
    stays in the transcript: the stored assistant message is text plus `artifacts`; when the log is rendered
    for any model (`tt:91`, and the native path) the latest version of each artifact is appended as fences and
    older versions are replaced by one line. Without this the model cannot revise its own work.
- Artifact-mode instruction, added to the system message when the chip says Artifact: "Give complete files. Put
  each in its own fenced block with `title=\"<path>\"`. Do not describe files you have not included." For Neon
  it does not forbid Canvas; in Files mode the in-flight no-Canvas line stands.
- Store: assistant messages gain an `artifacts` JSON column; versions are rows of the same `id`.
- Session events (`ui/src/api.ts:38` neighbours): `{ type: "artifact", artifact }` and
  `{ type: "note", code, text }`.

Save flow (the only way artifact bytes reach the disk):

1. `POST /api/sessions/{id}/artifacts/{artifact_id}/save` with `{ version, files?: [path], into?: "sub/dir" }`.
2. No working folder: `409 { code: "no_workdir" }`. The UI opens the folder picker of `WorkdirChip`
   (`ui/src/chat/chips/WorkdirChip.tsx`, `setChatWorkdir` at `ui/src/api.ts:1118`), then repeats the call.
3. With a folder: the server builds one `write_file` call per file (`crates/core/src/tools/edit.rs:317`) and
   runs them through the session's normal tool executor, so the chat's permission mode decides. One
   `permission_asked` for the batch, listing every path, marking the ones that exist, with the diff
   (`ui/src/chat/parts/DiffView.tsx`) for those. The workdir containment check is the tool's own.
4. The result is a tool row in the turn ("Saved 3 files to <folder>") and is stored in the log as tool calls
   and results, so the model knows the files now exist.
5. Never silently overwrite; never write outside the folder; never save an artifact marked `complete: false`
   without saying so in the permission card.

### 2.6 UI

- `ui/src/chat/turns.ts:39`: add `ArtifactPart = { kind: "artifact"; id; title; artifactKind; files; entry;
  source; complete; version; versions; openUrl? }` to `Part`, and `{ kind: "note"; code; text }`.
- `ui/src/chat/parts/artifact.ts`: types and the reducer (a new version of a known id replaces the card in place
  and adds to `versions`).
- `ui/src/chat/parts/ArtifactCard.tsx`: header (title, kind, "v2 of 2" switcher, source badge "Gemini Canvas"
  or the model name), tabs **Code** (file list on the left when there are several; the existing code block
  renderer from `ui/src/components/Markdown.tsx`) and **Preview** (only for Html, React, Svg, Markdown),
  actions **Save to folder**, **Copy**, **Download .zip**, **Open in Gemini** (only with `openUrl`), and for an
  unreadable Canvas the single action Open in Gemini plus "Ask for the code".
- `ui/src/chat/parts/ArtifactPreview.tsx` and `artifactBuild.ts`: section 2.7.
- `ui/src/chat/SidePane.tsx`: "Open in side pane" for a large preview.
- Markdown rendering skips the fence ranges an artifact owns, so the code is not shown twice.
- Notes render as one quiet line under the answer (thinking not set, model downgraded, output shortened).
- Action cards for typed errors (section 1.4) reuse the permission card's layout.

### 2.7 The preview sandbox

**Frame.** Not `srcdoc`: a `srcdoc` frame inherits the app's own content security policy and its policy lives in
markup the artifact could sit next to. Instead the server serves one small trusted shell,
`GET /artifact-frame`, with these headers:

```
Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' data:;
  style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:;
  connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'
Cross-Origin-Resource-Policy: same-origin
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

and the element is `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" src="/artifact-frame">`.
The `sandbox` directive in the header gives the document an opaque origin even if someone opens the URL in a
tab: no cookies, no storage, no access to the app, and no reading the Asterick API (any request from it is
cross-origin and `connect-src 'none'` blocks it first). Never add `allow-same-origin`, `allow-top-navigation`,
`allow-popups`, `allow-forms`, `allow-downloads` or `allow-modals`.

**Protocol.** The shell holds about 40 lines of our code: it waits for one `postMessage` from its parent
(checked with `event.source === window.parent`), receives `{ html }` or `{ importMap, entry, css }`, writes the
import map and a module script, and reports `ready`, `error { message, line }` and `console` lines back. The
parent accepts messages only when `event.source` is that frame's `contentWindow`, and treats every field as
untrusted text (rendered as text, never as HTML).

**Building, in the parent, as strings only** (`artifactBuild.ts`, loaded lazily):

| Kind | Build |
| --- | --- |
| Html | Sent as it is. Relative `<script src>` and `<link href>` that name other artifact files are inlined |
| Svg, Markdown | Wrapped in a minimal page (Markdown through the existing renderer to static HTML) |
| React / JSX / TSX | Each file is transformed to an ES module with **sucrase** (JSX and TypeScript only; small, no eval, no plugins). Each module becomes a `data:text/javascript` URL in an import map keyed by its relative path; `react`, `react-dom/client` and `react/jsx-runtime` map to copies vendored under `ui/public/artifact-runtime/` and sent as data URLs too. The entry mounts the default export into `#root` |

Why sucrase and not the alternatives: Babel standalone is about 3 MB and exists to run plugins we do not need;
esbuild-wasm is about 10 MB and its bundler is more than a preview needs. Keep esbuild-wasm as the fallback if
real artifacts need bundling features sucrase lacks (CSS imports, JSON imports).

**Network.** Off by default: bare imports other than React resolve to a stub module that throws "'<name>' needs
the network; allow it for this preview". The card then shows **Allow network for this preview**: the frame is
reloaded from `/artifact-frame?net=1`, whose policy adds only `https://esm.sh` to `script-src` and
`connect-src` and `https://cdn.tailwindcss.com` to `script-src`, and the import map sends bare imports to
`https://esm.sh/<name>?external=react,react-dom`. The choice is per artifact, not remembered across chats, and
the card says which hosts are allowed. Gemini's Canvas apps commonly use Tailwind classes and icon or chart
packages, so many will look bare until network is allowed; say that in the empty state rather than hiding it.

**What remains possible, stated plainly.** A script in the frame can navigate the frame itself to another site
and so send out whatever it holds; a policy cannot stop that. The only thing it holds is the artifact's own
code, which the model wrote. With network allowed it can also load code from esm.sh. It cannot reach the app,
the disk, the Asterick API, cookies or other tabs. An endless loop freezes only the frame's process in practice;
the card has Stop (removes the frame) and a 10 s "preview is not responding" notice driven by a heartbeat
message. In remote show mode (`crates/server/src/remote.rs`) the same route and headers apply; the remote
allow-list must include `/artifact-frame` and nothing else new.

## 3. Tests

Comma (`comma/lib/gemini-web.test.ts`, fixtures in `comma/lib/fixtures/`, existing fake DOM and `fake-chrome.ts`):

| Fixture | Asserts |
| --- | --- |
| `gemini-canvas-code.html` (chip plus open panel with an editor stub exposing models) | list finds one chip; read returns full content, language, title; `read_by: "monaco"` |
| `gemini-canvas-virtual.html` (only 30 of 200 lines in the DOM, a Copy button) | the copy capture returns 200 lines; the real clipboard stub is untouched |
| `gemini-canvas-doc.html` | a text Canvas becomes `<title>.md` |
| `gemini-canvas-multi.html` (two chips) | one artifact, two files, `entry` chosen |
| `gemini-canvas-streaming.html` | `canvasBusy` keeps the watch from finishing |
| `gemini-canvas-unreadable.html` | `found: 1, read: 0`, note `canvas:unread`, no throw |
| `gemini-stopped.html`, `gemini-empty.html` | `finish: "length"`; code `empty` in 10 s, not 170 s |
| `gemini-wrong-account.html` | `wrong_account` |
| `gemini-deep-research.html`, `gemini-dialog.html` | tool chip switched off; `needs_confirmation`; dialog closed with Escape only |
| `gemini-no-stop-button.html` | long quiet time used, note `stream-indicator:absent` |
| `gemini-health-*.html` | `gemini_health` names the missing control |
| rules tests | `request_id` replay returns the stored result; the kept list survives the sweep; `not_logged_in` does not back off |

Relay (`src/tests.rs`): artifacts and images pass through in both JSON and SSE; an artifact-only answer is not
"empty"; error bodies carry `action`; `fallback: false` returns the web failure; `finish` maps to
`finish_reason`; the caller going away triggers `gemini_cancel`.

Asterick core: `from_fences` (named files, a single whole document, ordinary snippets left alone, a tool fence
never becomes an artifact, nested fences); `safe_path` (absolute, `..`, drive letters, `CON`, long names);
`as_text` round trip; `client::parse` with artifacts and notes; prompt budget keeps the newest result whole and
stays under the limit; `ModelError::Down` names Relay, not GLM (a router test with a closed port, next to
`router:1851`); typed provider errors fall back on a route and show on a pin.

Server: save with no folder is 409 `no_workdir`; save asks permission once for the batch; a denied permission
writes nothing; a path outside the folder is refused; `/artifact-frame` sends the exact headers, with and
without `net=1`.

UI: the reducer replaces versions in place; the card hides Preview for plain code; `artifactBuild` turns two
TSX files into an import map with no network host in it; a bare import yields the "needs the network" stub; a
message from a window that is not the frame is ignored.

Live check (manual, through Comma, one run each): chat 20's prompt at Low with no folder gives an artifact card
and Save offers the picker; the same at High; a signed-out Edge gives the sign-in card; Relay stopped gives the
Relay sentence.

## 4. Phased plan

| Phase | Scope | Done when |
| --- | --- | --- |
| 0. Fixtures | Capture live Gemini pages: Canvas code, Canvas doc, two chips, streaming, stopped answer, wrong account, a tools-menu snapshot. Create `gemini-selectors.ts` with no behaviour change | Existing tests pass on the new table; the Canvas candidates in 2.3 are confirmed or replaced |
| 1. Truthful errors | `ModelError::Down` (Relay, not GLM); typed error body and action cards; `comma_offline` with Edge wording; no stand-in for pinned Neon; `not_logged_in` without backoff; `wrong_account` | Each of rows 1, 2, 5, 13b, 18 shows its target sentence |
| 2. Timing and duplicates | `deadline_ms` ladder; `request_id` replay; `gemini_cancel`; the queued note; composer check before a second send; `autoDiscardable: false` | Asterick never gives up before Comma; a retry never types a second prompt |
| 3. Answer integrity | `finish: "length"`; `empty`; the long quiet time without a stream indicator; `model_after`; thinking notes; the prompt budget; pictures in chat replies; tool-chip and dialog handling; `gemini_health` and the drift banner | Rows 4, 6-9, 11, 12, 16c, 16d, 17 pass their fixtures |
| 4. Artifacts for every model | `Artifact` types, `from_fences`, storage, events, the card with Code, Copy, Zip, Save to folder through `write_file` permissions, the folder picker on `no_workdir`, the Build chip | Sonnet's multi-file answer shows a card and saves into the folder after one approval |
| 5. Preview | `/artifact-frame`, the shell, `artifactBuild` with sucrase and vendored React, Allow network, Stop, the side pane | An HTML and a two-file React artifact render offline; a Tailwind one renders after Allow network |
| 6. Canvas | `geminiCanvas*`, `canvasBusy`, the kept list, Relay pass-through, Open in Gemini, the unreadable fallback, versions | Chat 20's prompt gives a card with the real code, a preview, a save, and a working Gemini link |
| 7. Canvas on purpose | The `canvas: true` argument, used by Artifact mode on Neon when phase 6 has read every Canvas in a week of use | `canvas_set` is true and the extraction rate stays at 100 percent; otherwise leave it off |

Phases 1 to 3 are what make Neon "just work"; 4 and 5 are useful with no Gemini at all; 6 depends on 0.
