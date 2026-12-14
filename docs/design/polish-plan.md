# Chat polish plan: UI, flow, speed, Neon first

Date 2026-12-14, main e5d4c81. Advice only: no code was changed for this document.

Inputs: `docs/design/ui-capability-gif-test.md`, the 20 GIFs in `C:\coding\_scratch\ui-gifs\` (key frames looked at as stills), the stored log of chat 101 read from the live app (`GET /api/sessions/101/messages`), the built bundle in `web/dist`, and the code in `ui/src/chat`, `crates/core/src/agent.rs`, `crates/server/src`, `comma/lib`.

How sure each finding is:

- **Read**: the cause is in the code at the line given, and the stored log or a measurement agrees.
- **Likely**: the code allows it and it fits the frames, but it was not reproduced.
- **Open**: not found; what to record so it can be found.

## 0. The short version

Five causes explain most of what the GIFs show.

1. **The page draws a run twice whenever the stored log is read during it.** A run this page started has no `before`, so the log is never cut where the run began. Any refetch (window focus, the first load of a new chat, the reload at the end) shows the stored turn and the live turn together. The same cause makes the "2 / 2" pager under a new picture.
2. **The end of every run waits about 2 s on a dead port.** `settle` awaits seven refetches; one is `/api/chat/models`, which probes the local model and takes 2.0 s when GLM is off. For those 2 s the finished run is still "live": the ghost turn, the stray "Writing… 0:02", the Stop button.
3. **Retry stores the question again.** The server stores his message as soon as a model takes the request and keeps it when the request then fails. Try again sends it as a new message. Chat 101 holds the pricing-card question three times (messages 28, 29, 30).
4. **Auto build prefers "it is a page" over "a folder is set".** "create a tiny vite + vanilla js page" matched `self_contained`, which wins over the folder.
5. **Nothing tells the thread that the user is needed.** The scroller follows only by distance from the bottom, any layout scroll can switch that off, and the approval card is an ordinary part in the flow. The tool timer starts before the question is asked.

Top fixes, in order: one turn drawn once (1, 2, 3); the approval dock and honest timers (5); Auto picks Files when a folder is set (4); Neon fails fast and counts down instead of 5 minutes then a static "49 s"; Neon streams code and shows its sources.

## 1. Diagnosis per glitch

### 1.1 Duplicate turn while answering, and at the end of every answer (Read)

- `ui/src/chat/turns.ts:89-92` `settledMessages` cuts the stored log only when `run.before != null`.
- `before` is set only by the `attached` event (`ui/src/chat/runs.tsx:133-145`), which only a page that joins a run mid-turn receives. A run started here keeps `before: null` (`runs.tsx:125`).
- The server already knows it: `crates/server/src/routes.rs:309` computes `before` for every run, and sends it only on attach (`routes.rs:391-394`).
- So for a run started here, the page draws `toTurns(all stored messages)` and then the live run under it (`ui/src/chat/ChatPage.tsx:254-300`). The moment the stored log contains the run's own messages, they show twice.

What reloads the log mid-run:

| Trigger | Where | When it bites |
|---|---|---|
| First load of a new chat | `ChatPage.tsx:51-68`: `ask` starts, then `navigate`; the new page's first `messages` fetch lands after the server stored his message (`agent.rs:1105-1109`) | Every first message of a new chat. Scenario 2, frames #5 to #10. |
| Window focus | `ui/src/main.tsx:22` `refetchOnWindowFocus: true`, `staleTime: 15_000` | Alt-tab away and back during any answer over 15 s. The follow-up scenario. |
| The reload when the run ends | `runs.tsx:194-202` | Every run, for as long as the slowest of the seven refetches takes (1.2 below). The "ghost copy with the finished answer above and below the question". |
| Events stream reconnect | `ui/src/shell/serverEvents.ts:91-95` invalidates every query | After sleep or a server restart mid-run. |
| A trash or restore notice | `serverEvents.ts:122-125` | Rare. |

The "2 / 2" pager under a fresh picture (scenario 4, #13) is the same bug: `ChatPage.tsx:220` builds `everyPart` from the stored turns plus the live parts, the picture is in both, and `imageVersions` (`ui/src/chat/parts/imageReducer.ts:295-314`) groups the two copies as two versions.

### 1.2 The 2 s tail after every run: stray "Writing…", late title, Stop still shown (Read, measured)

- `runs.tsx:194-202`: `settle` does `await reload()` over `messages`, `sessions`, `drafts`, `x-feed`, `chat-choice`, `chat-models`, `chat-images` before it drops the live card.
- `/api/chat/models` took 2.03 s, 2.03 s, 2.01 s in three calls; `/api/status` 2.02 s. Both call `local_model_up` (`crates/server/src/routes.rs:873-877`, used at `crates/server/src/chat.rs:44-48`), which waits on a connect to a port nothing listens on.
- Until `reload` resolves, `run.ended` is unset, so `ChatPage.tsx:175` says `running`, the composer shows Stop, and `waitFor` (`turns.ts:101-109`) returns `writing` because the last part is text that has been quiet over 3 s, or a finished picture. That is the "Writing… 0:01" under a finished answer (8b #13) and "Writing… 0:02" under a finished picture (4 #13).
- The sidebar title stays "Chat 101" for the whole run because `sessions` is only invalidated at the end (`runs.tsx:197`, `serverEvents.ts:120`).

### 1.3 Extra user bubbles on Retry (Read)

- `crates/core/src/agent.rs:1105-1109`: his message is appended once `self.model.chat(request)` returns a stream. For Neon that is at once (progress events come first), long before any answer.
- When the request then fails (the 5 minute timeout), the message stays, with no reply.
- `ChatPage.tsx:285`: Try again is `send(run.user)`, an ordinary new message. The server appends it again.
- Stored log of chat 101: messages 28, 29 and 30 are the same question; 36 is the question that was stopped. The model was then sent three copies.
- "Ask again" and "Retry on another model" on a finished reply (`ChatPage.tsx:212-216`, `TurnView.tsx:138-196`) also append by design: a second question bubble and a second answer.
- After Stop there is no marker: `toTurns` (`turns.ts:122-188`) has no notion of a question with no reply.

### 1.4 Neon with a folder and Build on Auto wrote no files (Read)

- `crates/core/src/agent.rs:290-313` `build_for`. Files is chosen first only when `workdir.is_some() && claims::changes_project(asked)` (line 294). `CHANGE_PROJECT` (`crates/core/src/chat/claims.rs:99-101`) has "improve, update, edit, fix…" but not "create, make, build, scaffold".
- The prompt was "create a tiny vite + vanilla js page with an animated gradient title". `self_contained` (`claims.rs:117-119`) is true: "create" is an `ASK_VERB`, "page" is `STANDALONE`, nothing is `IN_PROJECT`. Line 303 then returns Artifact, folder or not.
- The report guessed the folder was set too late. It was not that: `route.setup` is read at the start of every run. The rule itself sends a "page" to Artifact. `ui/src/chat/chips/BuildChip.tsx:13` says so in its own words ("or for a self-contained page or component").
- Related: a question such as "explain how to create a file in Python" counts as a build too (`asks_for_action`, `claims.rs:160-162`: verb plus object), so in a chat with no folder it gets the Artifact note and loses its tools.

### 1.5 Permission card below the fold, timer counts the wait (Read for the timer, Likely for the scroll)

Timer:

- `agent.rs:963-971` sends `tool_started` before the tool asks permission inside `dispatch_in`.
- `turns.ts:217` stamps `startedAt` on `tool_started`; `turns.ts:235-236` sets `ms` at `tool_finished`. The card's stopwatch (`ui/src/kit/affect/ToolCall.tsx:120-121`) runs for the whole of it. Hence "Running… 9s" while nothing runs, and "4m 07s" for a 3.4 s command.
- `agent.rs:438`: the reply's `seconds` is wall time since the turn began, so the footer says "494 s" for a turn whose model time was about 40 s.

Scroll:

- `ui/src/kit/arc/ChatThread.tsx:96-104`: `stick` is recomputed on every `scroll` event, whoever caused it. `ChatThread.tsx:124-136` follows growth only while `stick` is true.
- `ChatPage.tsx:334` opens the terminal pane as soon as a command part exists, and `ui/src/styles.css:158` gives it `flex: 0 0 min(40%, 560px)`. The chat column narrows, every paragraph re-wraps, the content grows by hundreds of pixels in one step. If the browser's scroll anchoring moves `scrollTop` first, a `scroll` event fires, the distance is over 48 px (`STICK_DISTANCE`, line 31), `stick` turns false and the observer stops following. The card then lands below the fold.
- Nothing treats a waiting card as special: `ui/src/chat/parts/PermissionCard.tsx:58-65` only changes the tab title.

### 1.6 No search card for Neon (Read)

- Neon answered from Gemini's own grounding; message 35 has no `web_search` call, so there is no tool part to draw (`ui/src/chat/ToolRow.tsx:13`).
- Comma throws Gemini's sources away: `comma/lib/gemini-page.ts:205` lists `source-footnote` and `sources-carousel-inline` among the tags it skips.

### 1.7 Artifact call timed out after 5 minutes, then a static "waits 49 s" (Read)

- One flat deadline: `crates/core/src/providers/config.rs:295-297` gives `deadline_ms` 320 s; `comma/lib/gemini-web-rules.ts:49-52` leaves the watch all of it less 15 s.
- `comma/lib/gemini-web.ts:1351-1378` `watchAnswer` loops in 15 s rounds until done or the whole budget is spent. There is no rule for "no first word for a long time" or "no growth for a long time".
- A timeout backs its path off (`gemini-web.ts:808`, `gemini-web-rules.ts:228`). The next call is refused before anything opens (`gemini-web.ts:813-817`) with the seconds baked into the sentence and no `retry_at`.
- `ui/src/chat/parts/notes.ts:86-89`: the `wait` card shows that sentence as its title. With no `retry_at` there is no body and no clock, and Retry is live the whole time. Each early press is one more stored question (1.3).

### 1.8 Bare "JavaScript" label, then the card pops in (Read)

- The label: `comma/lib/gemini-page.ts:217` walks every child of `code-block`, including the header that holds the language name, so the text gets a line "JavaScript" before the fence. Stored replies 16 and 31 begin "JSON" and "JavaScript".
- The empty area: `comma/lib/gemini-web-rules.ts:488-499` `stablePrefix` holds back everything from the first line of an open fence ("a tool block or code arrives whole"). An artifact answer is one long fence, so for 33 s only the label streams.
- The pop: `ui/src/chat/TurnView.tsx:211-219`. While streaming, text is plain markdown; when the run ends it is split into artifact cards. A different tree, mounted at once, at a different height.

### 1.9 Tool cards collapse at the end, and Undo disappears (Read)

- Live, the parts are tool, settled-permission line, tool, settled-permission line. `TurnView.tsx:231-243` `blocksOf` starts a new tool block after every non-tool part, so there are 4 cards and 4 "Edited automatically … Undo" lines.
- Stored, there are no permission parts (`turns.ts:122-188` builds only text, pictures, tools, plans, notes). The same 4 tools are now adjacent, so `ToolRow.tsx:179-185` folds them into one closed "Wrote a file 4 times" group.
- So the reply shrinks by about 8 rows when it finishes, and **Undo for an auto-accepted edit is lost about 10 s after the edit**, when the run ends. That is a function loss, not only a jump.

### 1.10 Chip row wraps and jumps (Read)

- `ui/src/chat/chips/ChipRow.tsx:17-27` and `ui/src/styles.css:239-242`: one `flex-wrap` row of nine controls (model, thinking, Private, folder, Permissions, Ask/Plan/Auto-accept, Build, Image, cap).
- The thinking hint is an inline member of that row (`ui/src/chat/ChoiceChips.tsx:120-127`), so it pushes the rest onto new lines. The row is 2 lines normally and 3 with the hint or with the terminal pane open.
- The docked notice line collapses when empty (`styles.css:176-177`), so it moves the composer when it appears.
- The "Permissions jumps in front of Ask/Plan" in the report is the wrap changing which chip starts a line; the order in `ui/src/chat/chips/index.ts:24` does not change.

### 1.11 Terminal pane squeezes the chat (Read)

`ChatPage.tsx:334` and `styles.css:158`, as in 1.5. It opens on `tool_started`, before approval, showing "Waiting for output…".

### 1.12 Undo toast (Read: the code says 10 s)

- `ui/src/shell/Sidebar.tsx:266` already passes `duration: 10_000`, and `ui/src/kit/arc/ToastStack.tsx:116, 236` honours it. The report's "about 5 s" was an estimate; the tester's screenshot plus click took about 10 s.
- What is missing: no keyboard path to Undo, and the clock keeps running while the window is not focused.
- "Trash (0)": not found in code. `Sidebar.tsx:216-218` returns nothing at a count of 0. Open; an optimistic update of the `trash` cache removes the question.

### 1.13 Coarse Neon streaming (Read)

- Measured from the stored `timings` notes of chat 101: `first_text` was 4.5 to 17 s of each answer. Words only exist for the last 2 to 10 s.
- Partials are read every 250 ms (`gemini-web.ts:1323`) but only up to the last finished sentence or line outside a fence (`stablePrefix`), and a hidden tab renders in bursts.
- There is no "thinking" feedback during `first_text`: the line says "Answering" from the send to the first word.

### 1.14 The 226 s between the command result and Neon's summary (Open)

- Stored times: tool result 13:22:41, final answer 13:26:27.
- The reply's `timings` note is from the first step (total 20.8 s): `agent.rs:1129` keeps the first note with a given code and drops later ones, so the slow step's times are lost.
- Record every step's timings (phase 4) and the cause will be in the log the next time.

### 1.15 Comma tabs closed from outside, stray about:blank (Likely)

- The tester is `caller:tester`. `comma/lib/agent-tabs.ts:31` `CALLER_IDLE_MS` is 2 minutes, applied at `agent-tabs.ts:522` and `530-539`: a caller's tabs close after 2 minutes with no call. The 5 minute timeout and the 4 minute approval wait were both longer.
- `agent-tabs.ts:424`: a new tab is created at `about:blank` and then steered. A call that makes the tab and then fails or is abandoned leaves it blank until the idle sweep.
- The 4-tab cap (`agent-tabs.ts:27`) refuses or queues; it does not close tabs, so it is not the cause.

### 1.16 Small truths

| Seen | Cause |
|---|---|
| Red "Model is not connected" while Neon and Sonnet answer | `ui/src/shell/Sidebar.tsx:183-185` draws the local model's state. `status.chat` (cloud can answer) is not used there. |
| Neon, Hydrogen and gemini-web twice in the picker | `/api/chat/models` lists `comma:gemini-web:Neon` and `relay:gemini-web:Neon`; `ui/src/modelNames.ts:29-37` names both "Neon". `ChoiceChips.tsx:147-162` draws every row. |
| No "stopped" marker | 1.3. |
| "Gemini made no picture" in a large empty box | The failed card keeps the picture's aspect box (`ui/src/chat/parts/ImageCard.tsx:360`). |
| Hard swap from grain to picture | `ImageCard.tsx:100-125` has transitions; at 400 ms a frame the GIF cannot show them. Open; check live at phase 6. |
| 2 s of nothing after Enter on `/` | `ChatPage.tsx:51-68`: up to three calls in a row (create, choice, folder), then an awaited `sessions` refetch, before the page changes. No optimistic bubble. |

### 1.17 The open items

- **False "Nothing was changed on your PC" on a pure explanation.** `agent.rs:929-947` `check_claims` runs on every reply that called no tool, whatever was asked. `claims_action` (`claims.rs:141-149`) fires on "I'll create a small example", "Let me write…", "the server is running on…". Nothing checks that he asked for an action.
- **The command tool does not say how Windows behaves.** `crates/core/src/tools/command.rs:97-100`: the description says "with bash" and nothing about Git Bash on Windows, or that the command runs in a kill-on-close job object (`crates/core/src/tools/spawn.rs:1-2, 99, 143`), so `&`, `nohup` and `start` leave nothing running.
- **No background-process tool.** Every process belongs to the job object of one call, or to the server. A dev server or tunnel cannot outlive the call, and dies with Asterick.
- **"Live" claimed without a check.** Nothing fetches a URL before the reply says it is up.

## 2. UI direction

### 2.1 The idea: a page with a margin, and slips

The thread is already a page: serif prose (Source Serif), a warm near-black ground, one green. Keep that, and make everything that is not prose obey one rule.

- **Prose is the page.** No bubble, no box, no background behind the assistant's words.
- **Everything else is a slip.** A tool call, a permission, a picture, an artifact, a search, a cooldown: one hairline rectangle (`--line`, `--r-md`, no fill, no shadow), with a 28 px caption row in Geist Mono 12 px (icon, verb and object, the figure right-aligned and tabular), and a body that opens downward. One component draws the caption row for all of them, so they line up to the pixel.
- **The margin carries the state.** A 2 px run line in the left gutter of the reply in flight, 12 px left of the text, as tall as the reply. It is the only animated thing on the page while a reply is made.

| State | Run line | Stage line (fixed slot under the reply) |
|---|---|---|
| Sending (before `started`) | none; his bubble at 60% opacity | none |
| Queued | dotted, still | "Waiting for a Gemini tab (2 ahead)" |
| Thinking (sent, no word yet) | the existing beam, sweeping down | "Neon is thinking 0:07" |
| Writing | solid `--text-3`, still | empty (the words are the feedback) |
| Tool running | solid | empty (the slip's own stopwatch runs) |
| Needs approval | solid amber | "Waiting for you 0:42" |
| Slow (30 s with no word) | beam | "Gemini is slow. Stop, or switch to Sonnet" |
| Cooling down | dotted amber | "Gemini cools down, trying again in 0:41" |
| Stopped | none | a quiet "Stopped" line with Ask again, stored |
| Failed | solid red, 1 s, then none | the failure slip |
| Done | fades out in 240 ms | replaced by the footer at the same height |

Colour rule, held everywhere:

- Green (`--accent`) means done or go.
- A new `--wait` amber (about `#d9a441` on dark, `#9a6b00` on light) means it waits for him, and is used for nothing else.
- Red means failed.
- No gradients (the picture's developing grain is the one texture), no glows, no pulsing borders, no skeleton shimmer on cards, no scale-in on cards.

Motion budget, from `ui/src/kit/arc/motion-tokens.ts`:

- 160 ms crossfades for words that swap (`duration.fast`).
- 240 ms for a slip opening (grid rows 0fr to 1fr, `duration.standard`, the standard curve).
- Springs only for the toast and the scroll pill.
- New words keep the existing fade (`StreamWord`).
- Reduced motion: crossfades only, the beam still.

### 2.2 Streaming render

- **Anchor on send, then follow.** On send, his message scrolls to the top of the viewport, and the live reply gets a minimum height of the viewport less the bubble, so the first screenful of the answer streams into reserved space with no scroll movement at all. Only when the answer passes the fold does the thread follow at the bottom. Component: `ThreadScroller`.
- **Words in frames.** Deltas are folded once per animation frame (4.3), so growth is smooth however the network chunks arrive.
- **Finished blocks are frozen.** The streaming text is cut at blank lines outside fences. Every block but the last is a memoised `<Markdown>`; only the last re-parses. Component: `TextBlock` in `TurnView.tsx`, `components/Markdown.tsx`.
- **Code streams in a window.** An open fence draws as a code slip with a fixed 280 px body that tails. An open fence that names a file is already the artifact slip in its `writing` state: caption "Writing App.jsx", figure "212 lines". When the fence closes the same slip turns into Code / Preview at the same height: a 160 ms crossfade of the body, nothing moves. Components: `ArtifactCard.tsx` (new `writing` prop), `splitArtifacts` in `parts/artifact.ts` (must accept an unclosed last fence).
- **One tree for live and stored.** The live run is drawn by the same `TurnView`, under the same key the stored turn will have, so the end of a run is a prop change, not a remount: open slips stay open, nothing re-animates, the height does not change. `kit/Bubble.tsx:52-63` must stop switching between `motion.div` and `div` (use `initial={false}` for stored turns).

### 2.3 The slips

| Slip | Caption row | Body | Changes |
|---|---|---|---|
| Tool | icon, "Wrote package.json", "+14 -0", time | diff or result, folded | A settled permission is no longer a separate line: it is this slip's second caption ("edited automatically", Undo). Stored and live look the same. Runs of the same tool stay as rows under one group head that is open while its turn is the newest. `ToolRow.tsx`, `kit/affect/ToolCall.tsx`, `blocksOf` in `TurnView.tsx`. |
| Permission | amber rule on the left, "Run npm install && npm run build?", "waiting 0:42" | the command or the diff | Buttons: Allow once (primary, Enter), Deny (Esc), More. Mirrored in the approval dock (2.5). `PermissionCard.tsx`, `permission.css`. |
| Command | "$ npm install && npm run build", "exit 0 · 3.4 s" | the last 6 lines of output inline, "Open terminal" for the rest | The time is the command's own. `parts/commands.ts`, `TerminalPane.tsx`. |
| Picture | the prompt in `--text-3`, "1024 × 1024 · 12 s" | the picture in its aspect box | A failure is a one-line slip ("Gemini answered in words instead of drawing", Try again, Edit prompt) with no empty box. Versions are counted by distinct id. `ImageCard.tsx`, `imageReducer.ts`. |
| Artifact | file name, kind, "512 lines" | Code / Preview at a fixed height | The `writing` state (2.2). The network banner inside Preview takes its line from the start (empty until needed) so allowing the network shifts nothing. `ArtifactCard.tsx`, `ArtifactPreview.tsx`. |
| Search | globe, "Gemini searched the web", "6 sources" | the sources as a list: title, host | New for Neon's own grounding (5.5); same look as the `web_search` tool card so both read as one thing. `ToolRow.tsx`, a `sources` part. |
| Cooldown | clock, "Gemini cools down", "0:41" counting | "It failed a moment ago. Trying again by itself." Buttons: Try now on Sonnet, Cancel | Replaces the static sentence. `ActionCard.tsx`, `parts/notes.ts`. |
| Failure | red rule, one sentence | the buttons that fix it | As today (`ActionCard.tsx`); Retry replaces, never appends (3.3). |
| No folder | folder, "No working folder" | "Create C:\coding\<name>" (primary), "Pick a folder" | 3.1. `NoFolderCard.tsx`. |

### 2.4 Empty and error states

- `/`: keep the greeting and the centred composer. The move to the docked composer is one layout animation of the same composer element (240 ms), and his message is drawn at once, before the server answers (3.6). `ChatPage.tsx` `NewChat`, `Composer.tsx`.
- A chat with nothing in it: "Nothing has been said here yet." stays.
- Loading a chat: the existing `ThreadSkeleton`, shown only after 150 ms, so a warm cache never flashes it.
- Every error is a sentence and a way out, as a failure slip. No raw strings, no red paragraphs: `reply-error` (`TurnView.tsx:101-110`) becomes the slip.
- The sidebar service line: when cloud models can answer, the local model being off is a quiet line "Local model is off" in `--text-3`, not red. Red only when nothing can answer. `Sidebar.tsx:179-195`.

### 2.5 Layout stability

- **Composer chips: one line, always.** Five controls and an overflow:
  - `[Neon · Low ▾]`: model and thinking in one chip; its popover has the thinking control on top and the model list under it.
  - `[folder ▾]`.
  - `[Ask | Plan | Auto]`.
  - `[Build: Auto ▾]`.
  - `[Image]`.
  - `[⋯]`: Private, Permissions, the cap. The cap chip shows in the row only when a cap is set and over 70% used.
  - Under a 560 px column the chips drop their words and keep their icons (a container query on `.chip-row`).
  - Components: `ChipRow.tsx`, `ChoiceChips.tsx`, `chips/index.ts`, `MeterChip.tsx`, `ShieldChip.tsx`, `styles.css:239-248`.
- **One notice slot.** The line above the docked composer is always 20 px high. It carries, by priority: the approval dock, the model-down notice, the thinking hint, the drift banner. Nothing else may add height near the composer. `ChatPage.tsx:312-316`, `styles.css:175-177`, `DriftBanner.tsx`.
- **The approval dock.** While a permission waits, the notice slot becomes a 40 px amber-ruled bar: "Run npm install && npm run build?" with Allow once, Deny, Show. It is the same question as the card in the thread, answered from either place. It cannot be below the fold. New `ApprovalDock.tsx`, fed from `run.parts`.
- **The terminal pane does not resize the thread.** Under 1400 px it opens as a sheet over the right edge (absolute, with a shadow, Esc closes), and the thread keeps its width. From 1400 px it docks, and the thread column stays `--col` wide and centred in what is left. It opens when the first output arrives, never on a question. `SidePane.tsx`, `TerminalPane.tsx`, `ChatPage.tsx:334`, `styles.css:155-158`.
- **The stage line slot is always there** for the newest reply: 24 px, holding the stage line while it runs and the footer (time, model, seconds) after. `Working` and `MessageActions` in `TurnView.tsx:90, 111-128`.
- **Numbers are tabular** wherever they tick: timers, counts, sizes.

### 2.6 Auto-scroll rules

1. Following is his intent, not a distance. It turns off only on his own input (wheel, touch, PageUp, Home, arrow keys, a drag of the scrollbar) and on only when he sends, presses the pill, or scrolls to within 48 px of the end himself. A `scroll` event with no input in the last 150 ms never changes it. Set `overflow-anchor: none` on the scroller. `ChatThread.tsx:96-104`.
2. On send: his message goes to the top of the viewport (2.2), following is on.
3. While following: growth pins the end. One write per frame; no spring when the growth is over half a viewport.
4. A part that needs him (a waiting permission, a failure slip, the no-folder slip, a plan to approve): if following, bring it into view (`scrollIntoView({ block: "center" })` after layout); if not, do not move the page, and turn the pill amber with "Needs you". The dock is there in both cases.
5. Growth he caused (opening a slip) is never followed. Kept from today.
6. The end of a run changes nothing: no scroll, no height change.
7. Opening a chat: at the end, with the last question's top in view when the last answer is taller than the viewport.

## 3. Flow

### 3.1 Build: a folder means "work here"

New rule for `Route::build_for` (`agent.rs:290-313`), in order:

1. A picked mode holds.
2. A question is never a build. New `claims::is_question`: starts with how, what, why, when, which, who, explain, describe, compare, "tell me", "can you explain", or ends with "?" and has no "please" plus verb, and is not `DO_IT`. Returns `None`.
3. Not a build request (`changes_project || self_contained || asks_for_action` all false): `None`.
4. Neon at High: Artifact. No tools exist there. Keep the `build_switch_high` note, and give it one button "Redo on Low" that sets thinking Low and sends the same question as a retry (3.3).
5. **A folder is set: Files**, unless he asks to only see it. New `claims::only_show`: "show me", "preview", "mock-up", "as an artifact", "don't write", "without saving".
6. No folder and it needs hands (`needs_hands`): Files, which raises the no-folder slip.
7. No folder otherwise: Artifact.

- `BuildChip.tsx:13`: "Auto: Files when a folder is set; an artifact card when there is none, or when you ask to only see it. Neon on High always gives an artifact."
- The footer says "wrote 4 files" or "artifact, nothing saved" in place of "artifact mode", so the result of Auto is always stated.

No folder:

- The slip's primary button is "Create C:\coding\<slug>". The slug comes from the chat title: lower case, `[a-z0-9-]`, at most 40 characters, `-2` when taken.
- New `POST /api/chat/folders { name }` in `crates/server/src/chat.rs`: creates one folder directly under the clone root, checked by the same `checked_folder` rules after it exists. It never creates nested paths and never a name with a dot or a separator.
- The slip then sets it as the working folder and sends "The folder is set. Go ahead." (matches `DO_IT`, so it is a Files build).
- "Pick a folder" stays as the second button.

### 3.2 Model and thinking defaults

- A new chat starts on the model and thinking of the last chat he sent from (kept in `localStorage` as `asterick.chat.last`, read in `NewChat`), not always Auto with thinking Off (`ChoiceChips.tsx:14`, `crates/core/src/store/choice.rs:28-38`).
- Picking Neon sets thinking to Low unless he has picked a level for Neon before (kept per model in the same key). Low is the level with tools.
- On Auto the thinking control is not drawn (it is not applied there: `agent.rs:246-254`). One control fewer.
- The picker shows one row per name: `comma:` wins over `relay:` for Gemini web. The Relay rows move under a folded "Via Relay" group. `ChoiceChips.tsx:137-162`, using `isRelayFallback` (`modelNames.ts:47`).
- The High hint lives in the notice slot, with its switch. It is not in the chip row.

### 3.3 Retry semantics

One rule: **a question is in the chat once.**

| Action | Today | New |
|---|---|---|
| Try again after a failure, or a resend of the same text after Stop | appends the question again | **Replace.** The server reuses the stored, unanswered question: nothing is appended, and `before` points at it. |
| A different message after a Stop or a failure | two questions in a row, no marker | Append. The unanswered one gets a stored-looking line "No reply (stopped)" with Ask again. |
| Ask again, or Retry on another model, on a finished reply | appends a second question and answer | **Replace, as a version.** The old answer is kept as version 1 of 2 behind the same pager the pictures use (‹ 1 / 2 ›). The model's context holds only the shown version. Needs a store change, so it is in phase 10; until then the button says "Ask again (adds a new answer)". |
| Retry while Gemini cools down | refused, and stores another question | The cooldown slip counts down and sends once by itself; Retry is not offered before zero. "Try now on Sonnet" sets the model and retries. |

### 3.4 Undo

- Keep 10 s. The clock stops while the window is not focused (`document.hasFocus()` false or `visibilitychange`), and restarts at 4 s at least on return.
- The toast shows its key: "Undo  Ctrl+Z". `ToastStack.tsx` listens while a toast with an action is at the front:
  - Ctrl+Z when the focus is not in a field that has text (so text undo in the composer is never stolen);
  - plain `Z` when nothing is focused.
  - New `shortcut` field on `ToastAction`; a line in `ShortcutSheet.tsx`.
- The same key undoes the newest auto-accepted edit while its slip shows Undo and no toast is up.
- Undo on an edit survives the end of the run. It is drawn from the stored call, like the diff (`ToolRow.tsx:56-70` already rebuilds the diff from arguments). The server's undo route needs only the call id (`PermissionCard.tsx:89-97`).
- Trash: update the `trash` and `sessions` caches optimistically before the request, and roll back on failure, so the list and the count never lag.

### 3.5 Neon cooldown and fallback messaging

- Stall (5.2): "Gemini has not started answering after 60 s." Buttons: Keep waiting, Stop, Switch to Sonnet. Not a failure yet; the run goes on unless he acts.
- Timeout: "Gemini did not answer. Nothing was lost; your message is kept." Buttons: Try again (replace), Try on Sonnet.
- Cooldown: the slip in 2.3. It retries by itself once at zero. A second failure in a row ends in the timeout slip with Sonnet as the primary button.
- Limit reached and another model answered (the Hydrogen case): keep the honest note, add "Use Hydrogen for this chat" and "Use Sonnet for this chat" as buttons, so he does not have to open the picker.
- Hourly or daily cap: "Neon is at its hourly limit until 6:40 pm." with a live clock and the same two buttons.

### 3.6 Fewer clicks elsewhere

- First message on `/`: navigate at once to an optimistic thread (his bubble, the stage line), and run create, choice and folder in the background. Send the choice and the folder with the create call (one round trip: `POST /api/sessions { key, choice, workdir }`).
- The sidebar title is his first line, set optimistically at send. Today it is "Chat 101" until the run ends.
- Enter answers the waiting permission with Allow once when the composer is empty and has focus; Esc denies. The dock says so.
- After "Switch to Files" on the build note (`NoteLine.tsx`), re-send the request by itself (as a replace), instead of "Send the request again".
- Stop leaves the composer holding the stopped message's text when nothing was answered yet, so "stop, fix a word, send" is one edit.

## 4. Optimisation

### 4.1 Measured

| What | Number |
|---|---|
| `index-*.js` | 1,229,659 B raw, 383,522 B gzip. One chunk for every route: `ui/src/App.tsx:6-27` imports all pages eagerly. |
| `index-*.css` | 242,448 B raw, 43,419 B gzip |
| Lazy chunks already split | `ViewsChart` 428 KB, `artifactBuild` 207 KB, `server.browser` 202 KB |
| Static serving | No `content-encoding`, no `cache-control`, only `last-modified` (`routes.rs:140`, plain `ServeDir`). 1.47 MB uncompressed on a cold load; the same over the phone tunnel. |
| `/api/status`, `/api/chat/models` | 2.0 s each while GLM is off (`routes.rs:873-877`) |
| `/api/sessions/101/messages` | 51,804 B, uncompressed, refetched whole on every focus and after every run |
| `/api/sessions/:id/workdir` | 2,366 B: carries the whole folder list on every read (`chat.rs:297-315`) |
| Neon overhead per call (chat 101, 8 calls) | queued 1 to 2 ms; open 29 to 134 ms (2.5 s and 8.9 s when the tab had to be reopened); temp 0 to 1 ms; model 0 to 58 ms; thinking 47 to 66 ms; tools 2 to 17 ms; **type 423 to 2,169 ms**; send 152 to 186 ms (3.5 s once); read 7 to 10 ms |
| Neon model time | first word 4.5 to 17 s; whole answer 6 to 33 s |

After phase 7 (feat/polish): the chat entry `index-*.js` is 874,008 B raw, 280,560 B gzip (from 1,229,659 / 383,522), with X, Jobs, Settings, Projects, Skills, Trash, the shot page and the phone app each loaded on first visit. The 180 KB target is not met yet; the visualizer pass is still to do. Served with br/gzip, `immutable` on `/assets/*`, `no-cache` on the page, and an `ETag` (304) on `messages`.

A fresh `vite build` report was not run: `web/dist` was built today (18:30) from this tree, and its sizes are the measure. What is inside the 1.23 MB chunk was not broken down; add `rollup-plugin-visualizer` once in phase 7 to see it.

### 4.2 First paint and bundle

- Route-level `lazy()` in `App.tsx` for X (`Posts`, `Setup`, `Today`, `XLayout`), Jobs (six pages), `Settings`, `ProjectsPage`, `SkillsPage`, `PhoneApp`, `Pairing`, `TrashPage`, `ShotPage`. Chat and the shell stay eager. Target: under 180 KB gzip for the chat entry.
- `CommandPalette` and `ShortcutSheet` load on first open.
- Per-workspace CSS (`x.css`, `jobs.css`, `routing.css`, `settings.css`) moves with its lazy route.
- Server: `tower_http::compression::CompressionLayer` (br and gzip) on the API and static routes, except SSE responses (`text/event-stream` must not be buffered). `cache-control: public, max-age=31536000, immutable` for `/assets/*`, `no-cache` for `index.html`.
- Fonts: preload the three latin files the chat needs (Geist, Geist Mono, Source Serif roman). The Source Serif italic loads when first used.
- `ThreadSkeleton` after 150 ms only.

### 4.3 Streaming re-renders

Today, per delta:

- `runs.tsx:150, 153, 160` set the `live` state up to three times.
- The context value changes, so every `useRuns()` consumer renders: `ChatPage`, the `Sidebar` (`Sidebar.tsx:237`), every `ArtifactCard` (`ArtifactCard.tsx:41`), every `ImageCard` (`ImageCard.tsx:201`).
- `useSessionChat.ts:26` runs `toTurns` over the whole log with no memo, so every `TurnView` gets new objects and every stored message is parsed by react-markdown again.

The cost of one delta grows with the length of the chat. Direction:

1. **Split the context.** `RunsActionsContext` (the stable callbacks: ask, draw, save, stop, attach…) and a store for the live runs read with `useSyncExternalStore` and a selector: `useLiveRun(session)`, `useIsRunning(session)`. Cards use the actions only. The sidebar uses `useIsRunning`.
2. **Fold deltas per frame.** In `run()` push events into a per-run buffer; a `requestAnimationFrame` flush folds the buffer with `applyEvent` and commits once, with `quietSince` and `stored` in the same commit. Flush immediately on `finished`, `error`, a permission, and when the tab is hidden (rAF does not fire there: use a 100 ms timer).
3. **Memoise the stored turns.** `useMemo(() => toTurns(settledMessages(data, cut)), [data, cut])` with `cut = run?.error ? null : run?.before`. `React.memo(TurnView)`; callbacks through refs so their identity is stable.
4. **Freeze finished markdown blocks** (2.2), and memoise `Markdown` by its text.
5. `useNow()` (`ui/src/jobs/hooks.ts:79-86`) ticks only inside the small `Elapsed` leaf, not in `Working` and `ChatWait`, which re-render the stage line's parent every second.

### 4.4 Long chats

- First step, no library: `content-visibility: auto; contain-intrinsic-size: auto 240px` on every turn but the last four. The browser skips layout and paint for what is off screen, find-in-page and anchors keep working, and the scroll height stays stable because `auto` remembers the real size.
- Second step, only if a chat over about 300 turns is still slow: window the list. Keep the newest 60 turns mounted and a "Show earlier" row that mounts 60 more, holding the scroll position. Real virtualisation fights the pinned-to-bottom scroller and the variable heights of slips; do not start there.
- A tool result over 20 KB is stored whole but sent to the page as its first and last 4 KB, with "Show all" fetching the rest.

### 4.5 Server round trips and payloads

- `local_model_up`: connect timeout 300 ms, and the result cached for 10 s in `AppState` (one probe shared by `/api/status` and `/api/chat/models`). This alone takes 2 s off every run's tail, off the model picker, and off the status poll.
- `settle` (`runs.tsx:194-226`): await only `messages`; fire the rest without awaiting; never invalidate `chat-models` here (it changes on `routing_changed`, which already has its event, `serverEvents.ts:126-128`).
- `messages`: an `ETag` (the last message id and count) so a focus refetch is a 304. Later `?after=<count>` so the reload after a run fetches only the new messages.
- `workdir`: drop `folders` from the GET; the popover already has `/api/chat/folders` (`WorkdirChip.tsx:44`).
- Opening a chat fires `messages`, `chat-choice`, `chat-workdir`, `chat-models`, `chat-caps`, grants, `chat-images`, `status`, `sessions`, `trash`. After the probe fix they are all a few ms locally; do not build a bootstrap endpoint yet.
- SSE: one `write_file` crosses three times (`tool_started` arguments, the `permission_asked` diff, the reloaded log). Send `tool_started` with arguments cut to 2 KB plus `arguments_bytes`; the full arguments come with the stored log. The Comma to bridge partials send the whole stable text every 250 ms (`gemini-web.ts:1341`): send `{ seq, at, add }` (the suffix) instead.
- Keep-alive comments on the run stream are fine as they are.

### 4.6 Neon's remaining overhead

- **Typing (0.4 to 2.2 s, grows with the chat).** Every call opens a new Gemini chat and types the whole conversation (`gemini-web.ts:1138`, `typePrompt` at `gemini-web.ts:612-627`).
  - Short term: for prompts over 4,000 characters skip the script path and its 600 ms wait, and go straight to one `Input.insertText`. Log which path ran (`type:script` or `type:cdp`) in `timings`.
  - Long term: reuse the Gemini chat of an Asterick chat and type only the new turn (5.8).
- **Temporary chat toggle.** 0 to 1 ms in these runs because chats are kept. The 1.1 s seen earlier is only on one-shot calls that use Temporary chat. Fold its state read into `geminiPrepare`, and skip the click when the lane was pre-warmed with it on.
- **Picker checks.** Model 0 to 58 ms and thinking 47 to 66 ms: already label-first. The thinking read can come from the same `geminiPrepare` sample as the model label, which removes one page call (about 50 ms). Low value; do it with the typing change.
- **Open.** 30 to 130 ms warm; 2.5 to 8.9 s when the resident tab was closed or asleep. Keep lane A resident while any Asterick chat page is open (a heartbeat from the UI through the bridge every 5 minutes) in place of the flat 30 minutes (`gemini-web.ts:57`).
- **Picture timeouts.** The watch default is 200 s (`gemini-web-rules.ts:50`); pictures take 11 to 13 s. Add a stall rule: no "drawing" indicator and no picture after 45 s, or the indicator gone and no picture for 15 s, ends as `no_image`.
- **The 5 minute text timeout.** 5.2.
- **Done detection** is already 500 ms after the action row (`gemini-web.ts:1321`). Leave it.

## 5. Neon priorities, ranked

1. **One turn, drawn once.** Neon runs are the longest, so they show the ghost most. Phase 1.
2. **Fail fast, then say when.** A stall rule in `watchAnswer`: no first word 60 s after send at Off or Low, 150 s at High; or no growth for 45 s with no streaming indicator. Then a cooldown that carries `retry_at`, counts down, retries once by itself, and offers Sonnet. A retry he asked for is not refused by a backoff under 60 s: the server waits it out and shows the stage "cooling down". Phase 4.
3. **A folder means Files.** Phase 3.
4. **Approval that cannot be missed, and honest times.** Not Neon-only, but Neon's tool turns are where 4 minutes were lost. Phase 2.
5. **Show the search.** Read Gemini's sources in place of skipping them; draw the Search slip. Phase 5.
6. **Stream code, and drop the "JavaScript" line.** Phase 5.
7. **Thinking feedback.** A `thinking` stage from Comma while Gemini shows its thinking mark (the sample already has `thinking`, `gemini-page.ts:97`), so the stage line says "Neon is thinking 0:07" and not "Answering" for 12 s. Phase 5.
8. **Per-step timings and model time in the footer.** So the next 226 s gap explains itself. Phase 4.
9. **Reuse the Gemini chat per Asterick chat.** Type only the new turn: about 2 s less per call in a long chat, no "older output was shortened", and Gemini's own context. The largest change, with real ways to go wrong (a chat edited elsewhere, a model switch mid-chat, a deleted Gemini chat), so it is last. Phase 10.
10. **Tabs for outside callers.** A test harness matter more than a user one. Phase 9.

## 6. Phased plan

Each phase ships alone and has its own live check through Comma with a GIF, as the test report did. "Tests" names what to add; all existing tests must stay green (`cargo test`, `node --test ui/tests`, `pnpm -C comma test`).

### Phase 1: one turn, drawn once

Fixes 1.1, 1.2, 1.3, the "2 / 2" pager, the stray "Writing…", the late title, no stopped marker.

Server:

- `crates/server/src/routes.rs:357`: chain one first event before `watch(watcher)`: `{"type":"started","before":<before>}`. `before` is already computed at line 309.
- **Reuse an unanswered question.** New `Store::unanswered_user(session) -> Option<String>`: the content of the last stored message when it is a user message. In `stream_run`, for `Run::Answer(Message::User { content })` whose content equals it: `before -= 1`, and pass the agent a flag so `agent.rs:1107-1110` does not append (the log already ends with it). A different text appends as today.
- `routes.rs:873-877`: `local_model_up` with a 300 ms connect timeout and a 10 s cache in `AppState`; `chat.rs:44-48` and `status` read the cache.

UI:

- `ui/src/api.ts`: add `{ type: "started"; before: number }` to `AgentEvent`.
- `ui/src/chat/runs.tsx`:
  - On `started`: `update(session, token, run => ({ ...run, before: event.before }))`, then `continue`.
  - In `settle`: await only `["messages", session]`, then drop the live run in the same tick; the other invalidations are not awaited; `chat-models` is removed from the list.
  - At `runs.tsx:222` (a finished run kept for a picture the log does not hold yet) set `before: null`, so the stored turn is drawn whole.
- New-chat path: `NewChat` passes `before: 0` into `ask` (the chat was just made), so the cut holds even before `started` arrives.
- `ui/src/chat/turns.ts`:
  - `toTurns` marks a user turn `unanswered` when the next message is a user message, or it is the last message.
  - `waitFor` returns `null` for a drawing run whose picture is done.
- `ui/src/chat/ChatPage.tsx`:
  - Draw the live run through `TurnView` in the same list, keyed `turns.length` and `turns.length + 1`, so the hand-over keeps the instances.
  - An unanswered user turn with no run in flight gets the line "No reply (stopped)" and Ask again, which sends the same text (the server reuses it).
- `ui/src/kit/Bubble.tsx:52-63`: always a `motion.div`; `initial={animated ? ENTER.initial : false}`.
- Sidebar title: at send, `setQueryData(["sessions"])` with his first line when the title is still "Chat N".

Tests:

- `ui/tests/turns.test.ts`:
  - a run with `before` set and `stored: true` cuts the log, own run or attached;
  - an ended run with `before: null` does not;
  - `toTurns` marks the unanswered question in logs shaped like chat 101's messages 28 to 31 and 36 to 38;
  - `waitFor` is null for a finished drawing.
- New `ui/tests/runs.test.ts`: move the event fold of `run()` into a pure `foldRun(run, event)` and test `started`, `attached`, `error`, `finished`.
- `ui/tests/images.test.ts`: `imageVersions` with the same id twice gives one version (defence in depth: dedupe by id).
- `crates/server/src/app_tests.rs`:
  - the send stream's first event is `started` with the right `before`;
  - the same text sent after a failed run is stored once and `before` points at it;
  - a different text is appended.
- `routes.rs`: the probe is cached (two calls within 10 s make one connect).
- Live: a new chat on Neon; alt-tab away and back mid-answer; a forced failure (Comma off) then Try again twice; Stop then resend. The GIF must show one bubble in each, and the log must hold one question.

### Phase 2: approval that cannot be missed, honest times

Fixes 1.5, 1.11.

Server:

- `AgentEvent::ToolFinished` gains `ms: Option<u64>`, measured inside the tool around the work itself, after any permission wait (`ToolCtx` gets a `started: OnceLock<Instant>` that the permission gate sets when it lets the call through, or dispatch sets when no question was asked).
- `ReplyMeta` gains `model_seconds` beside the wall `seconds`: a new sum of each model step's time from request to its end. The figure at `agent.rs:1154` is not it: that one runs from the first word and feeds the rate.

UI:

- `turns.ts`: a tool part gets `waitingSince` when a `permission_asked` arrives for the running call, cleared and `startedAt` reset on `permission_settled`; `ms` comes from the event when present.
- `ToolCall.tsx`: a `waiting` status with the amber rule, the label "Waiting for you" and the wait clock.
- New `ui/src/chat/parts/ApprovalDock.tsx` in the notice slot (2.5). It answers with the same POST as the card (`PermissionCard.tsx:73-87`; move `answer` into a shared hook `usePermissionAnswer`). Enter and Esc as in 3.6.
- `ChatThread.tsx`: the rules in 2.6. A new prop `attention: string | null` (the id of the part that needs him); when it changes to a value and following is on, the scroller brings `[data-attention="<id>"]` into view.
- `ChatPage.tsx:334`, `styles.css:155-158`, `TerminalPane.tsx`: the pane as a sheet under 1400 px, docked from there, opened on the first `command_output`.
- Footer: `model_seconds` when present ("Neon · 41 s"), with the wall time in the title.

Tests:

- `ui/tests/turns.test.ts`: `tool_started`, `permission_asked`, 4 minutes, `permission_settled`, `tool_finished { ms: 3400 }` gives a card of 3.4 s and a waiting state in between.
- A pure `followReducer` (the input and scroll rules of 2.6) with its own test file `ui/tests/follow.test.ts`: a layout scroll with no input keeps following; a wheel up stops it; a send starts it; an attention part while following asks for a scroll, while not following asks for the amber pill.
- Rust: a `run_command` that waits on a permission reports `ms` of the run only; `model_seconds` excludes the wait.
- Live: "Run npm install" with Ask mode on, at 900 px and 1500 px wide, with the thread scrolled up and at the end. The GIF shows the dock at once in all four, and the times.

### Phase 3: Auto picks Files when a folder is set

Fixes 1.4 and the false warning in 1.17.

- `crates/core/src/chat/claims.rs`: add `is_question` and `only_show` (3.1), with their patterns in `every_pattern_compiles`.
- `crates/core/src/agent.rs:290-313`: the order in 3.1. Update the test at `agent.rs:2131-2140` ("make me a landing page" with a folder is now Files; with no folder still Artifact) and add:
  - "create a tiny vite + vanilla js page with an animated gradient title" with a folder is Files;
  - "show me a mock-up of a pricing card" with a folder is Artifact;
  - "explain how to create a file in Python" is `None`;
  - Neon High with a folder is Artifact with the `build_switch_high` note.
- `agent.rs:929-947` `check_claims`:
  - Return early unless this turn was a build (`generated.build.is_some()`) or `claims::needs_hands(asked)`. Pass `asked` in; it is at hand in `generate`.
  - In `claims_action`, a sentence that matches only `ABOUT_TO` and is directly followed by a fenced block is not a claim ("Let me write a quick example:" then code).
  - Tests in `claims.rs`: six pure explanations that today raise the warning, among them "I'll create a small example to show the idea" with a fence and "Once the server is running on port 3000, open it", must not; the session-20 Canvas reply (`claims.rs:190`) still must.
- `crates/server/src/chat.rs`: `POST /api/chat/folders { name }` (3.1). Tests: creates under the root; refuses a separator, a dot, an existing protected name, a name over 40 characters.
- UI: `NoFolderCard.tsx` (Create and Pick), `BuildChip.tsx:13` (the new words), the footer words (`TurnView.tsx:120`), `NoteLine.tsx` re-sends after "Switch to Files", and "Redo on Low" on the High note.
- Live: the scenario 5 prompt on Neon Low with a folder and Build Auto writes the files; the same with no folder offers Create; "explain how a vite config works" in a folder chat gets no warning and no build.

### Phase 4: Neon fails fast, counts down, and explains its time

Fixes 1.7, 1.14, 3.5.

Comma:

- `gemini-web.ts:1351-1378` `watchAnswer`: track the time of the last growth (the watch outcome already carries `sawText` and the sample's `streaming`). End early with a new reason `stalled` when:
  - no text and no indicator 60 s after send (150 s when `args.thinking === 'high'`); or
  - text seen, no growth for 45 s, no indicator.
- A stall with text returns what there is as done, with a note `answer:stalled`. A stall with none throws `GeminiError('stalled', 'Gemini did not start answering.')`.
- `gemini-web-rules.ts:228`: `stalled` backs off like a timeout.
- `gemini-web.ts:813-817`: the backoff refusal carries `extra.retryAt` (now plus the wait) and a message with no seconds in it: "Gemini failed a moment ago."
- `timings` gains `type_via` and `stalled_ms`.
- Tests in `gemini-flow.test.ts` with the fake page: no text for 61 s ends as `stalled`, not at 305 s; text then silence returns the text; High waits 150 s; the backoff error has `retry_at`.

Server:

- `gemini_reply.rs:187`: `stalled` maps to the action `wait_or_switch` (new), with `choices` naming the next chat model on the route.
- `agent.rs:1129`: keep every step's timings. The note text becomes "step 1: …; step 2: …" (append when the code is `timings`, keep first-wins for the rest).
- A `backoff` refusal whose `retry_at` is under 60 s away, on an interactive chat request: emit `Progress { stage: "cooldown", until }`, sleep, try once more. Only a second refusal is an error.

UI:

- `parts/streaming.ts:29-38`: stages `cooldown` and `thinking`.
- `parts/notes.ts:86-89` and `ActionCard.tsx`: the cooldown slip with a live clock from `retryAt` (the `Elapsed` leaf counting down), one automatic retry at zero through the replace path of phase 1, "Try now on Sonnet", and no Retry button before zero.
- The slow line after 30 s with no word (2.1).
- The limit note's two buttons (3.5).

Tests:

- `ui/tests/notes.test.ts`: `wait` with `retryAt` gives a countdown card; without, the plain card; `wait_or_switch` names the model.
- Rust: two steps keep two timings; the interactive wait-out sends one request after the sleep (with a fake clock).
- Live: force a stall (block gemini.google.com in Comma's site list mid-request, or pause the tab). The GIF shows the slow line at 30 s, the stall at 60 s, the countdown, the automatic retry, and one question in the log.

### Phase 5: Neon streams code and shows its sources

Fixes 1.6, 1.8, 1.13.

Comma:

- `gemini-page.ts:217`: in `code-block`, walk only the `pre` (skip `.code-block-decoration`). The language still comes from the header through the `pre` case (line 216).
- `gemini-page.ts:205`: stop skipping `source-footnote` and `sources-carousel-inline` for the purpose of sources. Keep them out of the text, and collect `a[href]` under them, and under the answer's sources panel, into `sources: { title, url }[]` on the reading (unique by URL, at most 12, http and https only).
- `gemini-web-rules.ts:488-506` `stablePrefix`: hold back an open fence only when its info string is `tool` or absent. An open fence with a language streams up to its last finished line.
- Progress: report `thinking` while the sample says `thinking`, and `answering` at the first text.
- Tests:
  - `gemini-web.test.ts`: `stablePrefix` on an open `jsx` fence returns its finished lines; on an open `tool` fence returns the text before it.
  - A fixture with a `code-block` header gives no "JavaScript" line.
  - A fixture with a sources carousel gives `sources`.

Bridge and server:

- Pass `sources` through `done`.
- `comma.rs`: a `ChatEvent::Sources`.
- `agent.rs`: `AgentEvent::Sources { sources }`, kept in `ReplyMeta.sources`.

UI:

- A `sources` part (reducer in `parts/reducers.ts`, rebuilt in `toTurns` from `reply.sources`), drawn by the Search slip, placed before the answer's text.
- `parts/artifact.ts` `splitArtifacts(text, { open: true })` returns the unclosed last fence as an artifact in `writing` state.
- `TextBlock` uses it while streaming; `ArtifactCard` gets `writing`.
- The frozen-block markdown (2.2).

Tests:

- `ui/tests/artifact.test.ts`: an unclosed named fence is one writing artifact whose content grows; closing it gives the same artifact id.
- `ui/tests/streaming.test.ts`: blocks split at blank lines outside fences only.
- `ui/tests/turns.test.ts`: `reply.sources` becomes a sources part once.
- Live: scenario 6 (the pricing card) and scenario 7 (search the web). The GIF shows code growing inside the slip from the first seconds, no "JavaScript" line, no jump at the end, and a Search slip with links.

### Phase 6: layout that does not move

Fixes 1.9, 1.10, the picture's empty box, the composer jump.

- `TurnView.tsx:231-243` `blocksOf` and `ToolRow.tsx`:
  - a settled permission with a `callId` is folded into its tool's slip as a second caption, never a block of its own;
  - consecutive tools group live exactly as stored;
  - the group of the newest turn is open.
- `toTurns` rebuilds the "edited automatically" caption and Undo from the stored result ("created x: +14 -0", `ToolRow.tsx:57`).
- `ChipRow.tsx`, `ChoiceChips.tsx`, `chips/*`, `styles.css:239-248`: the five chips and the overflow (2.5), the container query, the hint in the notice slot.
- `styles.css:175-177`: the docked notice slot always 20 px.
- `ImageCard.tsx:360`: a failed picture with no image is a one-line slip.
- `ArtifactPreview.tsx`: the network line reserved.
- `NewChat`: the optimistic thread and the composer's layout move (2.4, 3.6); `POST /api/sessions` takes `choice` and `workdir`.
- `ThreadScroller`: anchor on send (2.2).

Tests:

- `ui/tests/turns.test.ts`: the live parts of the four-file turn and the stored log of the same turn give the same blocks (compare `blocksOf` of both).
- A Playwright-free layout check is not worth building. Use the live GIF: the chip row is one line at 900, 1200 and 1500 px, with and without the hint and the pane; the composer's top edge does not move across a whole run (compare the first and last frame).

### Phase 7: speed

- `runs.tsx`: the context split, the store, the per-frame fold (4.3).
- `useSessionChat.ts:26`: memoised turns; `React.memo(TurnView)`.
- `styles.css`: `content-visibility` on older turns (4.4).
- `App.tsx:6-27`: lazy routes; the fonts.
- `routes.rs:140`: the compression layer (not for `text/event-stream`), cache headers, the `messages` ETag, `workdir` without `folders`.
- `tool_started` arguments cut to 2 KB; Comma partials as suffixes.

Tests and measures (write the numbers into this file's 4.1 when done):

- React Profiler on chat 101 during a Sonnet answer: commits per second and the count of `TurnView` renders per commit. Target: 1, down from every turn.
- A render-count test: fold 200 deltas through the store and assert that a subscribed stored-turn selector fired 0 times.
- `web/dist` sizes after the split. Target: chat entry under 180 KB gzip.
- A cold load with the network panel, served compressed, with `immutable` on assets.
- Rust: SSE responses carry no `content-encoding`; `/assets/*` carries `immutable`; `messages` answers 304 to a matching `If-None-Match`.

### Phase 8: Undo, Trash and the small truths

- `ToastStack.tsx`: the `shortcut` on an action, the focus-aware clock, the key hint. `ShortcutSheet.tsx`: the line. `Sidebar.tsx:244-266`: optimistic `sessions` and `trash`.
- `Sidebar.tsx:179-195`: the quiet "Local model is off" when `status.chat` is true.
- `ChoiceChips.tsx:137-162`: one row per name, Relay rows folded; the remembered model and per-model thinking (3.2); no thinking control on Auto.
- Stop keeps the text in the composer when nothing was answered.
- Tests:
  - a pure `dedupeModels(rows)` test;
  - the toast clock with a fake timer and focus events;
  - the shortcut does not fire while a field with text has focus.
- Live: trash, wait 6 s, Ctrl+Z, the chat is back.

### Phase 9: the command tool grows up (the open items)

- **Say how it behaves.** `command.rs:97-100`, added to the description: "On Windows this is Git Bash: POSIX syntax, paths like /c/coding/app, no cmd built-ins (use `cmd //c` for those). The command and everything it starts are stopped when it ends, times out or is stopped, so `&`, `nohup` and `start` leave nothing running: use start_process for a server, a watcher or a tunnel." Read `spawn.rs:99-143` before writing the last sentence, to state exactly what happens to a child that outlives its parent when the call returns normally. Test: the spec text names Git Bash and `start_process` (a guard against it being dropped).
- **`start_process`, `process_status`, `stop_process`.** New `crates/core/src/tools/process.rs`:
  - Spawn outside the per-call job (on Windows `CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB`; a new session on Unix), with stdout and stderr to a log file under the data folder (never a pipe the server holds), so it outlives the call and a server restart.
  - A registry `processes.json`: `{ id, session, name, command, cwd, pid, started_at (process start time, against pid reuse), log }`, re-read at server start; entries whose process is gone are marked ended.
  - `start_process { command, name, ready_pattern?, ready_url?, ready_timeout_s? }` returns once the pattern is in the log or the URL answers 2xx or 3xx, or says exactly that it did not ("not ready after 20 s; last lines: …").
  - `process_status { id }`: alive, uptime, the last 40 lines.
  - `stop_process { id }`: kills the tree (`taskkill /T /F` on Windows).
  - Permission: asked like `run_command`, effect Run, never auto-accepted.
  - UI: the terminal pane lists "Running in the background" with Stop and the log tail; the chat header shows a small count.
  - Tests with a fake spawner as in `command.rs:249`: start, ready by pattern, ready by URL, not ready, stop, registry survives a reload, a reused pid with another start time is not adopted.
- **"Live" needs a 200.**
  - The prompt rule, in the tool's description and the chat note: never say a URL is up unless a tool result shows it answered.
  - New read-only tool `check_url { url }` (localhost, 127.0.0.1 and https hosts; GET, 5 s; returns the status and the first 200 bytes), effect Read, no question asked for localhost.
  - `claims.rs`: a reply that says "is live at", "running at" or "available at" with a URL, in a turn where no `check_url` or `start_process` result showed 2xx for that URL, gets the note "Not checked: <url> was not fetched." (a note, not the bold warning).
  - Tests: the three sentences with and without a matching result.

### Phase 10: bigger Neon and retry work

- **Reuse the Gemini chat.**
  - Asterick stores, per chat and model, the Gemini chat id and a hash of the transcript as last sent.
  - A call whose transcript begins with that hash plus exactly one new turn (and its tool results) sends only the new part with `chat: <id>`.
  - Anything else (a model switch, an edit, a version change, a deleted or missing Gemini chat, a failure to open it) falls back to today's full prompt in a new chat, and stores the new id.
  - Comma: `args.chatId` opens `chatUrl(id)` instead of `newChat`. The registry keeps such chats until the Asterick chat is trashed.
  - Tests: the hash rule; fallback on every mismatch; no double typing on a retry.
  - Measure `type` and `first_text` before and after on a 30-message chat.
- **Ask again as a version.**
  - A `superseded_by` column on messages.
  - A regenerate run marks the old answer's messages superseded and stores the new ones.
  - The context builder and `toTurns` skip superseded messages; the turn shows ‹ 1 / 2 ›.
  - Tests in the store and `turns.test.ts`.
- **Comma tabs for outside callers (1.15).**
  - A caller that has a call in flight elsewhere, or called within `RUN_IDLE_MS`, keeps its tabs when it passes `keep: true`; otherwise 2 minutes stays.
  - A tab still at `about:blank` 20 s after it was made, with no call running for its owner, is closed.
  - Tests in `tab-cap.test.ts` for both.

## 7. What not to do

- Do not add a virtualised list library before 4.4's first step is measured.
- Do not make the duplicate go away with a text comparison in the page ("hide the live bubble when the last stored message has the same text"). The same question asked twice on purpose would vanish. The cut by `before` is exact.
- Do not lengthen the Neon deadline. The fix for a hung answer is to notice it at 60 s, not to wait 15 minutes.
- Do not auto-open panes, cards or popovers that change the thread's width or height. The dock and the slips carry what needs to be seen.
- Do not add colour. One green, one amber, one red.
