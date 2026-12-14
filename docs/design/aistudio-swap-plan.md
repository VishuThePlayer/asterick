# AI Studio swap plan

Date: 2026-12-15. Advice only: no code was changed, Comma was not called, AI Studio was not opened. Written for an Opus implementer.

**Owner decision (2026-12-15):** Asterick's Gemini-web integration (Neon and Hydrogen on gemini.google.com, driven by Comma) is swapped for Google AI Studio (`aistudio.google.com/u/1`), driven by Comma the same way.

Sources: `ai-studio-exploration.md` (called "the explorer" below), `gemini-tab-manager.md`, `neon-direct-and-fast.md`, the code as it is today, and a read-only look at `data/asterick.sqlite`. **UNVERIFIED** marks anything nobody has seen live; each one is settled by a probe in phase 0 (section 8) or a live test in its phase.

File shorthand:

| Short | File |
| --- | --- |
| `web` | `comma/lib/gemini-web.ts` (1,666 lines, the Gemini web orchestrator) |
| `rules` | `comma/lib/gemini-web-rules.ts` |
| `page` | `comma/lib/gemini-page.ts` (functions injected into the page) |
| `sel` | `comma/lib/gemini-selectors.ts` |
| `queue`, `registry` | `comma/lib/gemini-queue.ts`, `gemini-registry.ts` |
| `box` | `comma/lib/message-box.ts` (`KNOWN`, the argument lists) |
| `api` | `jobs/apps/api/src/app.ts`, `gemini-chat.ts`, `gemini-web.ts` |
| `comma.rs` | `crates/core/src/providers/comma.rs` |
| `config.rs`, `router.rs` | `crates/core/src/providers/config.rs`, `router.rs` |
| Relay | `C:\coding\relay\src\gemini.rs` (a separate repository) |

## 0. Decisions in one screen

1. **A second driver on a shared core.** Not a copy of `web`, and not a refactor of it. The generic parts (queue, registry, pacing, CAPTCHA pause, drift, in-flight records, timings) move to neutral file names first, as pure moves. The AI Studio driver is built on them. Gemini web's own code is left exactly as it is.
2. **The driver works inside the page, as the Gemini one does** (`scripting.executeScript`, the page's own world, CDP input). The explorer designed around Comma's public tools (click, type, read_page), which is where his three "Comma gaps" come from. Inside the driver none of them exists, and **the clipboard is never used**.
3. **Ids:** `comma:aistudio:<API model id>` for chat and for pictures (the image route decides which). No `aistudio-image` family. No `aistudio-build` step: Build is a tool and a card, not a route step.
4. **Migration 0052 ships at the cutover (phase 4), not with the first chat code.** It only goes forward. Rollback is a transport switch, `[aistudio] via = "gemini-web"`, the same pattern as `[neon] via`.
5. **Thinking:** Asterick gains Medium. Off, Low, Medium and High are set on every request, read back, and reported. Tools go with every level: the rule "Gemini web at High answers without tools" does not apply to AI Studio.
6. **Tools:** the text protocol first, carried in AI Studio's System instructions. Structured output as the tool-call channel is decided by a measured A/B in phase 2. JSON jobs use a schema from the start.
7. **Chats are cleaned up.** The explorer's design has no cleanup at all; every run would leave a saved prompt in his Drive. Temporary chat if AI Studio has one, else delete through the registry, with the same safety checks as today.
8. **Build is detached** (it runs server-side; nothing holds a tab for 8 minutes). **The sync uses git as its base**: exports land on a branch `aistudio`, which is merged into `main`. No `base/` folder, no sidecar files, no hand-made rename detection.
9. **Routes keep the owner's rules.** Judge is Opus only. Check is Opus, then a full-size model. Flash-Lite never judges. The explorer's row "judging on API Hydrogen or Flash-Lite" is dropped.
10. **Relay** keeps `gemini-web:<Name>` as an alias answered by AI Studio, and gains `aistudio:<id>`.
11. **Gemini web code stays dormant behind the switch, then is deleted** in the last phase, on stated conditions.

## 1. Where the explorer's design is weak

The findings (sections 1 to 6 of his document) are solid and this plan builds on them. The design (section 7) has these problems.

| # | The explorer says | The problem | This plan |
| --- | --- | --- | --- |
| 1 | "Comma has no page-script tool", so no Monaco read; JSON and code come from the copy button plus the clipboard | True only of the tools an outside caller gets. Comma's own drivers already run page functions, in the page's world too: `geminiCanvasModels` reads Monaco models, and `geminiCanvasCopy` presses a Copy button with `navigator.clipboard.writeText` wrapped for that one click, so **the user's clipboard is never written** | The driver reads the DOM first, then uses the wrapped-copy read. No clipboard, nothing to restore |
| 2 | Build start box: click by x/y, then paste with Ctrl+V | The same layer mistake. `typePrompt` in `web` already does a CDP click at a point, Ctrl+A, then **one `Input.insertText`** ("never key by key, never the clipboard") | Section 4.2 |
| 3 | Portaled menus need x/y clicks | They are missing from `read_page`, not from the DOM. A page function finds `.cdk-overlay-container [role="menuitem"]` by name; `sel` already lists `.mat-mdc-menu-item` | Named menu items, as in `web` |
| 4 | New files beside `gemini-*.ts`; `providers/aistudio.rs` "a copy of `comma.rs`" | A copy of 1,278 Rust lines and most of 1,666 TS lines, kept in step by hand until one is deleted | One Rust client with a `Site`; a shared core in Comma (1.1) |
| 5 | `waitDone()` polls Run/Stop every 300 ms | Throws away what the Gemini work learned: 100 ms polls, an in-page watch with a MutationObserver, the watch driven by the service worker so a throttled hidden tab cannot stall it, and done needing a **positive** sign (not only "Stop is gone", which is also what a crashed or logged-out page shows) | Section 2.7 |
| 6 | No cleanup of the prompts each run saves | 50 runs a day is about 1,500 saved prompts a month in his Drive and AI Studio library | Section 1.3 |
| 7 | "One chat lane and one build lane", the tab held while a build runs | A build ran 7m 54s. The bridge's longest deadline is 15 minutes and a lane lease is 10. His own evidence says the build runs server-side and survives the tab | Detached builds (4.1) |
| 8 | A deny list for Publish, Deploy, Share, billing | A deny list fails open: a new dangerous button is allowed until someone lists it | An allow list: the driver can only press controls named in its selector table, and a test fails if any pattern there can match a forbidden word (4.4) |
| 9 | Sync keeps `base/`, a hash snapshot, `<file>.aistudio` sidecars, and infers renames from equal hashes | It rebuilds a three-way merge by hand, and leaves stray files in the project | A git branch is the base (4.3) |
| 10 | `.gitignore` from the export "plus `node_modules/` and `dist/`" | Editing a tracked file on `main` makes it differ from the export for ever; every later change to it upstream conflicts | Extra ignores go in `.git/info/exclude` |
| 11 | Zip safety is zip-slip only | A zip entry under `.git/` (a hook) would run code on the next git command. Also missing: size limits, links, Windows reserved names, case twins, CRLF conversion | Section 4.4 |
| 12 | Preview runs `npm i && npm run dev` from the card | `npm install` runs install scripts of packages a model chose (a mistyped or invented package name is arbitrary code). `processes.rs` also needs a `Permit` "for exactly this line" | Section 4.6 |
| 13 | Routes: "replies and judging: API Hydrogen or Flash-Lite" | Breaks two standing rules (`strength.rs`, commit `621f6b3`): a light model never judges, and the judge route never falls back | Section 5 |
| 14 | Ids `comma:aistudio-image:nano-banana-3`, `comma:aistudio-build` | Invented short names where real ids exist; a route step for something that is not a model hop | Section 1.4 |
| 15 | Images: press Download, into the bridge's picture folder | A detour through his Downloads folder. `geminiFetchImages` already fetches the picture inside the page and returns the bytes | Section 3 |
| 16 | Citations "render as footnotes"; a JSON card | Sources already exist end to end (`ChatEvent::Sources`, `SourcesSlip.tsx`). Nothing to build | Reuse |
| 17 | State in `data/aistudio/projects.json` | Asterick's state lives in SQLite with migrations | Tables (4.7) |
| 18 | Phase 1 "removes the gemini-web provider from the picker" | That removes the working path before the new one has run a single real turn, and strands 14 pinned chats | Cutover is its own phase, after chat, tools and pictures work |
| 19 | "Thinking level dropdown… no token-budget field" | See 2.2: the brief for this plan says AI Studio exposes a thinking budget. What he saw on the Gemini 4 and 3.8 models is a level list. The mapping handles both | Section 2.2 |
| 20 | Streaming: "the answer lands in a burst over the last 1 to 1.5 s; read only the final answer" | Measured on a three-sentence answer. A long answer was never tried | UNVERIFIED; one live test decides (2.7) |

### 1.1 Reuse or rewrite: the tab manager

What each part of the Gemini stack is worth to AI Studio:

| Part | Verdict | Why |
| --- | --- | --- |
| `queue` (`GeminiQueue`: lanes A and B, classes user/auto/background, aging, leases, cancel, `busy`) | **Reuse as it is** | Nothing in it knows Gemini |
| `registry` (states, probe hash, retry times, tombstones, `adoptKnown`) | **Reuse as it is** | Pure; ids are opaque strings |
| `rules`: `Pacer`, `Backoff`, `CaptchaPause`, `DriftTracker`, `RequestLog`, `InFlight`, `Timings`, `FailFacts`, `stallOf`, `stablePrefix`, `composerHolds`, `GeminiError` | **Reuse as they are** | Pure |
| `gemini-progress.ts`, `agent-tabs.ts` (`tabBudget`, `sweepOrphans`), `cdp.ts`, `downloads.ts` (`watchDownloads`) | **Reuse as they are** | Site-neutral already |
| The selector table's shape (`Candidate` lists tried in order, which one matched is reported, `REQUIRED_CONTROLS`, health) and the fixture-plus-fake-page tests | **Reuse the pattern**, new table | Every selector is different |
| `page` (`geminiAct`, `geminiWatch`, `geminiRead`, `geminiHealth`) | **Write new, on the same shape** | Injected functions cannot import, and the DOM is different. `geminiCanvasCopy` (the wrapped copy) and `geminiFetchImages` carry over almost unchanged |
| `web`: lane take and free, watchdog, slot tab, revive, in-flight store, pause gate, cleanup sweep (about 500 lines) | **Write once more, as a plain module** (`site-runner.ts`) used by AI Studio only | Refactoring `web` to share it means risky edits to code that is about to be deleted. A copy inside `aistudio-web.ts` would bury the site steps. A module of functions taking a `site` object (`host`, `ownerPrefix`, storage keys, `isSiteUrl`, `homeUrl`) is the same effort and leaves nothing duplicated once Gemini web is gone |
| `web`: New chat, Temporary toggle, picker, thinking menu, tools drawer, sidebar delete, Canvas, Deep Research | **Not carried** | Gemini only |

Steps:

1. **Pure moves first (phase 0).** `gemini-queue.ts` becomes `lane-queue.ts`, `gemini-registry.ts` becomes `chat-registry.ts`, and the generic exports of `rules` move to `site-rules.ts`. The old files re-export the same names, so `web` and its tests do not change by a line. `GeminiError` becomes `SiteError` with the old name kept as an alias.
2. **AI Studio imports only the neutral files.** Deleting Gemini web later is then a clean cut.
3. **Storage keys** are new (`commaAiStudioRegistry`, `commaAiStudioInFlight`, `commaAiStudioPause`, `commaAiStudioConfig`, `commaAiStudioBuilds`); tab owners are `aistudio:shared:<slot>`.
4. **One tab budget for both sites.** `TabKind 'gemini'` (1 guaranteed, 2 at most) covers gemini.google.com and aistudio.google.com together. It is one Google account, and one of the two is dormant.
5. **The same callers:** `caller:asterick`, `caller:asterick-auto`, `caller:relay`. The same site allow list (the owner allowed the site already).

### 1.2 Lanes and the queue

- **Lane A (resident) and lane B (on demand), each serial**, exactly as today. Lane A parks on `prompts/new_chat?model=<default>` so the next request starts on a loaded page (`prewarm`).
- **Never navigate a tab that is answering** stays the rule (`steer`).
- **A build borrows lane B while nobody else wants it**, for live "Edited N files" progress, and gives it up under pressure (`tabBudget.onPressure`, or a waiting `user` request). The build is not harmed: it is checked again later by URL (4.1).
- **Tab takeover** (the explorer found his agent tab on primevideo.com): before every step the runner checks the tab is still on the site (`isSiteUrl`, `onAccount`). A tab that left is his now: it is never navigated back. A new one is opened; a request already sent is recovered by its chat URL when it has one, else it is `lost_after_send`. A build is always recoverable by `/apps/<id>`.

### 1.3 Cleanup: the delete registry applies here too

Every AI Studio run saves a prompt (`new_chat` becomes `/prompts/<driveId>`), in his library and his Drive. So:

| Request | Chat | Why |
| --- | --- | --- |
| One-shot text, JSON, picture | **Temporary**, if AI Studio has such a toggle (UNVERIFIED, probe U1) | Nothing saved, nothing to delete |
| No Temporary mode, or it could not be confirmed | Normal, then **deleted through the registry** after the answer is stored and returned | Never guess (`temp:unavailable`) |
| A conversation (2.3) or `keep_chat` | Normal, registered, deleted 7 days after its last turn | It must be reopened by URL |
| A picture that could not be read | Kept 7 days, with its URL on the card | "Open in AI Studio" |
| **Build apps** | **Never deleted by Comma** | They are his projects. The card links to them |

- The registry rules do not change: only an id that appeared in a tab Comma was driving, right after Comma's own send, ever enters it; only ids in it are ever deleted; the first user turn must match the probe hash; the URL must be that prompt's; only a dialog whose text says it deletes a prompt is confirmed; retries after 1 min, 10 min, 1 h; then `delete_failed`, listed for him.
- The leak guard carries over: a `/prompts/<id>` URL after a "temporary" send means the mode did not hold; the id is registered and deleted (`temp:leaked`).
- Where the Delete control is (the prompt's own menu, or the library row) is UNVERIFIED (probe U2).
- **Not relied on:** turning off autosave in AI Studio's settings. It is an account-wide setting he may want for his own use.
- **The explorer's leftovers** (his section 8: about 8 prompts and 2 apps) are the test material for delete, through `adoptKnown`, at no cost in prompts. Ask the owner first: his document says they are kept for him to inspect. The two apps stay.

### 1.4 Provider ids

- **`comma:aistudio:<id>`**, where `<id>` is the API model id: `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-pro-latest`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`.
  - The id is what `prompts/new_chat?model=<id>` takes, so there is no name table to drift.
  - It is the same string the API lane uses (`gemini:gemini-3.5-flash-lite`), so "API first, UI second" routes and the ledger show one model on two lanes.
  - `strength()` already ranks them right: an id holding `lite` is light, the rest are full-size.
- **Pictures:** `comma:aistudio:gemini-nano-banana-3` and `comma:aistudio:gemini-3.1-flash-image`, valid on the image route only (the rule that already says where a picture may come from). No separate family.
- **Build: no id.** A route step means fallbacks, scores and a judge. Build has none of them. It is the tools `aistudio_build` and `aistudio_sync`, a server module and a card.
- **One place decides what a step is.** Today nine files test `model.starts_with("gemini-web")` or the like: `router.rs` (`is_gemini_web`), `router/status.rs` (paced), `router/picker.rs` (group), `presets.rs` (`cost_class`), `rules.rs` (`is_paced`, `gemini_web_via`), `relay.rs`, `agent.rs` (`neon_high`), `comma.rs` (`picker_name`), `config.rs` (the parser). Add `HopSpec::site() -> Option<Site>` with `Site::GeminiWeb` and `Site::AiStudio`, and move each test to it. Paced and Paced cost class hold for both; "answers without tools at High" holds for `GeminiWeb` only.

### 1.5 Migration 0052

What the database holds today (read-only look, 2026-12-15):

- `sessions`: 13 chats pinned to `comma:gemini-web:Neon`, 1 to `comma:gemini-web:Hydrogen`.
- `model_scores`: reply 5.92 for `relay:gemini-web:Neon` and for `comma:gemini-web:Neon` (bake-off 2026-12-13).
- `chat_caps`: empty. `route_overrides`: chat, shiplog, check and judge; none names Gemini web.
- **The routes that name it are in `asterick.toml`** (`reply`, `quote`, `[chat] models`) and in code (`REPLY_ROUTE`, `Purpose::Image`). SQL does not reach those: they change by hand in the same commit.

The mapping (names compared without case):

| Old step, after `relay:` or `comma:` | New step |
| --- | --- |
| `gemini-web:Neon` | `comma:aistudio:gemini-4-neon` |
| `gemini-web:Hydrogen` | `comma:aistudio:gemini-4-hydrogen` |
| `gemini-web:Pro` | `comma:aistudio:gemini-pro-latest` |
| `gemini-web:Flash`, `gemini-web:Fast` | `comma:aistudio:gemini-3.8-flash` |
| `gemini-web` alone (the image route) | `comma:aistudio:gemini-nano-banana-3` |
| any other `gemini-web:<name>` (`Auto` and the like) | `comma:aistudio:gemini-4-neon` |

`0052_aistudio_swap.sql`, in the shape of 0047 and 0051:

1. A temp table `aistudio_map(old, new)` with the rows above, and the routes-before snapshot.
2. `route_overrides`: each step that is `LIKE 'relay:gemini-web%' OR LIKE 'comma:gemini-web%'` is replaced by `COALESCE((SELECT new FROM aistudio_map WHERE old = substr(value, instr(value, ':') + 1) COLLATE NOCASE), 'comma:aistudio:gemini-4-neon')`. A route that then holds a step twice keeps the first.
3. `route_revisions`: one row, source `migration:aistudio-swap`, only when a route changed.
4. `sessions.model`: the same replacement.
5. `chat_caps`: `INSERT OR IGNORE` under the new step; the old row stays.
6. `model_scores`: `INSERT OR IGNORE` under the new step with `source = 'carried from gemini-web (' || source || ')'`. The score is **provisional**: the same model family, but AI Studio has no consumer system prompt and its own thinking level. Phase 7 measures it again.
7. `chat_images.model` and the ledger keep their old text, as history.
8. Running it twice changes nothing.

Rules around it:

- **Old ids still parse after the cutover.** `route_revisions.before` holds them, and an Undo must not fail. `rules.rs` `warnings()` says "Gemini web is retired; use comma:aistudio:…". It is a warning, never a refusal at start.
- **Rollback without touching the database:** `[aistudio] via = "gemini-web"` answers every `comma:aistudio:<id>` step through the Gemini web client, with the table read backwards (`gemini-4-neon` is `Neon`, `gemini-4-hydrogen` is `Hydrogen`, anything else is `Neon` with a note). This is `NeonVia` once more.
- 0052 is the next number today. If another migration lands first, renumber.

### 1.6 Relay's gemini-web

Relay offers `gemini-web` and `gemini-web:<Name>` to any project on this machine, through the bridge's `/v1/gemini/chat` as client `relay`, and has its own copy of Comma's argument lists (`src/comma_known_args.json`, checked by `tests.rs`).

- **Not an option:** leaving Relay on Gemini web. The retired site would stay in live use on the same Google account, and the old code could never be deleted.
- **Not an option:** the bridge silently answering `/v1/gemini/chat` from AI Studio. A caller would be told `gemini-web:Neon` answered when it did not.
- **Decision (phase 4, a commit in Relay's repository):**
  - New models `aistudio:<id>`, listed from the bridge's `aistudio_models`.
  - `gemini-web` and `gemini-web:<Name>` stay accepted, mapped by the 1.5 table. The reply's `model` names what really answered (`aistudio:gemini-4-neon`), as Relay already does for its stand-in.
  - `relay.toml` `[gemini] via = "aistudio"` (default) or `"web"`.
  - Thinking words: `none` and `minimal` are `off`; `xhigh` is `high`.
  - The two image endpoints go to AI Studio's picture path.
  - `node comma/scripts/known-args.mjs` already writes both copies of the lists; Relay's contract test gains the `aistudio_*` tools it calls.
- `relay:gemini-web:*` steps in Asterick are moved by 0052 like the `comma:` ones. `[neon] via = "relay"` is left alone until the deletion.

### 1.7 Dormant behind a switch, then deleted

- **Dormant from phase 4:** no route, picker row or default names Gemini web. The code, its tests and its fixtures stay and keep passing. Comma opens no gemini.google.com tab unless a `gemini_*` tool is called, so dormant costs nothing at run time.
- **Deleted in phase 7, when all of these hold:**
  1. 14 days since the cutover with no `gemini_web` call in the bridge log;
  2. `[aistudio] via` was never set back to `gemini-web`, or the cause was fixed;
  3. Relay is on AI Studio;
  4. one AI Studio selector drift was found and fixed from the table alone (or a drill of it was done with a broken fixture).
- **What the deletion removes:** `comma/lib/gemini-*.ts` (but not the neutral files of 1.1) and its fixtures; the eight `gemini_*` tools in `box` and `tools.ts`; `/v1/gemini/*` and `/v1/comma/gemini-*` in `api`; `Site::GeminiWeb`, `[neon]`, `NeonVia` and `RelayImages`' Gemini path in Rust; Relay's web path. Old ids then parse as an alias of their AI Studio step, so old revisions still undo.
- **What the swap loses, said plainly:** Canvas reads (an artifact from a Gemini Canvas), Deep Research, and Gemini's video and audio marks. Build takes the place of Canvas for projects; artifacts from named fences are untouched. `agent.rs` `neon_high()` and the Artifact-reply notes key on a `gemini-web` pin: phase 4 must read that code and decide each case. I did not trace it.

## 2. The chat path

### 2.1 Opening a chat and choosing the model

- **By URL, always:** `https://aistudio.google.com/u/<user>/prompts/new_chat?model=<id>`. One navigation, no menu to drift.
- **Then read the model back.** An unknown id silently falls back to Neon (the explorer saw it). The page's model label must match the label recorded for that id by `aistudio_models`, before anything is typed. A mismatch is `model_not_found` with `sent: false`.
- **The "Unlock" dialog** (Carbon) is `model_locked`: not retried, and the model is marked out until the next `aistudio_models` refresh.
- **The picker is not driven in phase 1.** Add it only if a timing shows that changing model by URL on a parked tab costs 2 s more than the picker would. `timings.open` records it.
- `aistudio_models` reads, per model: the id, the label, and its thinking control (2.2). Cached 6 hours (`MODELS_TTL_MS`), no prompt spent.

### 2.2 Thinking: Off, Low, Medium, High, with tools

**A conflict to settle first.** The brief for this plan says AI Studio exposes a thinking *budget*. The explorer, on the Gemini 4 and 3.8 models, saw a `mat-select "Thinking Level"` and wrote "there is no token-budget field". Older models (the 2.5 family) have a budget in the API (`thinkingBudget`), and may show a toggle and a number in the UI. Probe U3 reads the control of each model on the picker. The mapping below covers both kinds, so the code does not depend on the answer.

| Asked | A level list (read live, in the order minimal, low, medium, high) | A budget (a toggle and a number) | The API lane (`gemini:`) |
| --- | --- | --- | --- |
| off | `Minimal` when offered, else the lowest offered. Reported as it was applied | The toggle off when the model allows it, else the least budget | `thinkingLevel: "minimal"`, or `thinkingBudget: 0` where the model allows 0 |
| low | Low | 1,024, or the least if that is higher | `low` |
| medium | Medium | 8,192 | `medium` |
| high | High | The most, or "dynamic" when offered | `high` |

Rules:

1. **A level not offered** goes to the next one up, else the next one down. The UI lane is free, so quality wins a tie. Off always goes down.
2. **Set on every request, never inherited.** The page defaults differ per model (Neon High, 3.8 Flash Medium, Flash-Lite Minimal).
3. **Read back before typing.** The result carries `thinking_asked` and `thinking_applied`. A difference is the existing quiet note ("the thinking level was not applied"), not a failure.
4. **Off is honest.** Gemini 4 cannot stop thinking. The picker shows "Off (minimal)" for such a model, from `aistudio_models`.

Code:

- `Thinking` in `crates/core/src/model/mod.rs` gains `Medium`. `HopSpec::thinking_levels()` gives Off, Low, Medium, High for `Site::AiStudio` and stays as it is elsewhere. `ui/src/api.ts` `Thinking` gains `"medium"`; `ChoiceChips.tsx` draws whatever the model row lists. `sessions.thinking` is text: no migration.
- `comma.rs` `level()` today sends nothing for Off ("off leaves the tab's"). For AI Studio it sends `"off"`.
- **With tools:** in `router.rs` `try_hop`, `answer_only` becomes `hop_spec(hop).site() == Some(Site::GeminiWeb) && …`. An AI Studio step gets the tools at every level. `toolsHint` in the UI shows nothing for AI Studio models.
- **The cost:** every tool step is one run (2 to 25 s, longer at High). The caps of 2.9 count each step.
- The API lane sends `thinkingLevel: "minimal"` for every call today (`gemini.rs`). Giving it the same four words is small and optional; do it in phase 2 if time allows.

### 2.3 System instructions and conversations

- **Phase 1 is stateless**, as Gemini web is: the bridge flattens the messages into one prompt (`flattenMessages`) and each request is a new chat. No new page surface.
- **Phase 2 puts the system message in AI Studio's System instructions field** (UNVERIFIED how it is opened and typed, probe U4). The tool protocol then sits where the model gives it weight, and out of the user turn. If the field cannot be driven, flatten as before, with note `system:in-prompt`.
- **Conversations (optional phase 2b).** A tool turn of six steps retypes the whole transcript six times. The alternative is the design of `gemini-tab-manager.md` 3.4, which was never built:
  - the bridge keeps `conversation -> { chat_id, hash of the messages already in that chat, turn count }`;
  - a request whose messages start with that prefix sends only the tail to the same `/prompts/<id>`;
  - Comma checks the page first (turn count and last-answer hash): same or ahead, type; changed or gone, type nothing and fail `chat_changed` or `chat_gone`, and the bridge starts a new chat with the whole transcript. Asterick holds the transcript, so a conversation is an optimisation, never the only copy.
  - **Build it only if phase 2 measures more than 4 s per tool step outside the model's own time** (`timings`: open, settings, type). Otherwise stateless is simpler and good enough.
- The prompt limit for the text protocol is `WEB_PROMPT_CHARS` = 28,000 today. AI Studio takes far more; start `AISTUDIO_PROMPT_CHARS` at 60,000 and raise it once `timings.type` for a prompt that long is known.

### 2.4 The tool-call channel

Three ways a tool call can travel:

| Channel | For | Against |
| --- | --- | --- |
| **A. Text protocol** (`text_tools.rs`: fenced `tool` blocks, results framed with a fresh code) | Works today on every text model; a turn can move between hops; nothing new on the page | A model can write a malformed block (`INVALID_TOOL_BLOCK`) |
| **B. Structured output** (a schema, one JSON object per reply) | A reply always parses; no fence reading | A schema dialog to set and keep in step with the tool list; the JSON shows in a code viewer, not in page text; the final answer travels inside a JSON string; it may switch Search off (UNVERIFIED, probe U5) |
| **C. AI Studio's own Function calling** | Native calls; the page keeps the model's thinking across steps | The page waits for a human to type each function result into its own form. The most page surface and the most drift. Not seen automated |

Two facts make B more plausible than it first looks: tool turns are already **buffered** (`How.buffered` shows no text until the end), so streaming is not lost; and the wrapped-copy read returns the exact JSON.

**Decision:**

1. **Phase 2 ships A**, with the protocol in System instructions. No new risk.
2. **Phase 2 also builds B behind `[aistudio] tool_channel = "text" | "schema"`** and runs an A/B (3 prompts each side, the same task).
3. **B becomes the default only if** it has fewer bad calls than A *and* a 60-line code file survives a `write_file` call inside the JSON string byte for byte *and* it is not slower by more than 2 s a step. The ledger already holds A's bad-block rate on Gemini web steps: read it first, since a rate near zero means B has nothing to win.
4. **C is not built.** Revisit only if both A and B prove unreliable at High.

**Measured in phase 2 (2026-12-15, Neon, Temporary chats, 7 prompts):**

- **A (text protocol):** 0 bad calls in 4 steps, at off and at high. A 60-line `write_file` came back byte for byte (2,360 B).
- **B (schema):** no working run. AI Studio's schema dialog would not take Comma's text: set from the page, Save kept its own example; with a `change` event, Save refused; through CDP, the box stayed empty. The answer came wrapped as `{"response": "<envelope>"}`.
- **Decision:** A stays the default. B stays behind `tool_channel = "schema"`, unused until the dialog can be driven.
- **JSON jobs** do not depend on the dialog either: by default the schema is put in the prompt (note `schema:in-prompt`), with Structured outputs off, and the bridge validates the JSON (`bad_json`). The dialog path waits behind `commaAiStudioConfig.schema = 'dialog'`.
- **2.3 conversations: not built.** Typing costs 0.06–0.4 s a step, since the page script types prompts of any length. The real cost outside the model is a cold or unresponsive background tab (open takes 18–42 s, against 0.4 s warm), plus 3–12 s of done detection on top of `ui_seconds`. Phase 7 works on those two.

The envelope for B:

```json
{ "type": "object", "required": ["say", "calls", "answer"],
  "propertyOrdering": ["say", "calls", "answer"],
  "properties": {
    "say":    { "type": "string", "description": "One short line, or empty." },
    "calls":  { "type": "array", "maxItems": 8, "items": {
                "type": "object", "required": ["name", "arguments"],
                "properties": {
                  "name": { "type": "string", "enum": ["<each tool name>"] },
                  "arguments": { "type": "string", "description": "The arguments as one JSON object." } } } },
    "answer": { "type": "string", "description": "The final answer in Markdown. Empty while calls is not empty." } } }
```

- `arguments` is a string in the first version: whether the dialog takes `anyOf` (one argument schema per tool) is UNVERIFIED.
- Rust: `text_tools::read_envelope(&Value) -> Vec<ChatEvent>` gives the same `ToolCall`s as the fence reader. Arguments that do not parse take the existing bad-block path.
- Results go back as today, framed with the render's code. The result rules of the protocol text stay.
- The schema is typed into the dialog only when its hash differs from the one last set on that tab.

### 2.5 Structured output for JSON jobs

- `ChatRequest` has `json: bool` today. Add `schema: Option<&Value>`. Jobs that set `json` today and have a fixed shape (the check verdict and the worth step are the likely ones; I did not list them) pass theirs.
- **API lane:** `responseSchema`. **UI lane:** Structured outputs on, `button "Edit JSON schema"`, `textarea "Enter a JSON schema"`, `button "Save the current schema"` (the explorer's selectors), then the run.
- **Reading the JSON:** the code viewer's DOM text, else the wrapped-copy read of its copy icon. Then parse, then validate against the schema in the bridge. A reply that fails either is `bad_json`, and the route moves on. The `done` event carries `json`.
- `json: true` with no schema: no toggle; ask in the prompt and read the first JSON object, as today.

### 2.6 Search grounding

- **Search is on by default on the page, so every request sets it, on or off.** Left alone it adds 10 to 20 s to a run (24.8 s in the explorer's grounded run) and may not combine with structured output.
- Asterick sends `search: true` only for a chat turn with no tools and no JSON. With tools, Asterick's own `web_search` does the searching, and the sources are its own.
- The numbered sources are read into `sources: [{ title, url }]`. `sources_of` in `comma.rs` turns them into `ChatEvent::Sources`, and `SourcesSlip.tsx` shows them. Nothing new in the UI.
- URL context, code execution and Maps are switched off on every request (the `settleTools` rule: anything on that was not asked for is turned off before typing).
- The API lane does not ground (429 on his key). A request that needs Search goes to the UI lane only.

### 2.7 Sending, done-detection, streaming, reading

One request, in order: take a lane; the tab on `new_chat?model=` (parked, or navigated); quick health (prompt box, Run, the model label); Temporary on and confirmed; settle the run settings (thinking, Search, structured output, the rest off); system instructions; attachments; type; read back; send; watch; read; **store the result and return it**; then cleanup.

- **Typing:** the prompt box is a real `textarea "Enter a prompt"`. Set it from the page (value and an input event) and read it back; on a miss, or over `CDP_TYPE_FROM` characters, the CDP path: click, Ctrl+A, one `Input.insertText`. A prompt is never typed twice after a send (`sendPrompt`'s rules, unchanged).
- **Sending:** press `Run` from the page; then a real click; then Ctrl+Enter (the button is named "Run Ctrl…", so the shortcut is likely; UNVERIFIED).
- **Started:** `Stop` shows, or there is one more model turn than the baseline.
- **Done needs all of:** `Stop` gone, `Run` back, the new model turn has its footer (`· 7.4s`), and the text was quiet for 500 ms. No footer: 1.5 s of quiet and note `footer:absent` (a degraded note, counted by `DriftTracker`).
- **The watch** is `aiWatch`, shaped like `geminiWatch`: a MutationObserver in the page, raced against a timer in the service worker, with plain 1 s samples as the fallback. Step polls are 100 ms (`POLL_MS`).
- **Stalls:** `stallOf` as it is. No start within 60 s (150 s at High), or no growth for 45 s, fails the request with what was read.
- **Progress:** `queued`, `opening`, `typing`, `sent`, then `thinking` while only the Thought panel shows, then `answering`. The footer's seconds are returned as `ui_seconds`.
- **Streaming:** phase 1 returns the final text only. One live test with a 600-word answer shows whether the text grows on the page. If it does, switch on `streamPartials` and `stablePrefix` as they are (they read the same sampler); if it truly lands in one burst, do not build streaming.
- **Reading the answer**, tried in order:
  1. the turn's own "Copy as Markdown" entry through the wrapped-copy read, if the turn menu has one (UNVERIFIED, probe U6): the model's exact Markdown, with nothing rebuilt from the DOM;
  2. the turn's DOM walked into Markdown, pressing "Show code" on collapsed blocks first;
  3. plain text, with note `response:fallback-selector`.
  The Thought panel is never part of the answer.
- **Failures** keep today's codes: `quota` (a rate-limit notice, with `retry_at` when it names a time), `model_locked`, `refused` (a blocked answer), `not_logged_in`, `captcha` (pause; never solved), `selector_drift`, `model_not_found`, `timeout`, `lost_after_send`, `busy`, `backoff`, `hourly_cap`, `daily_cap`, and the new `bad_json`, `chat_changed`, `chat_gone`.

### 2.8 The selector table

`comma/lib/aistudio-selectors.ts`, the same `Candidate` lists. First candidates from the explorer's section 6; the rest are filled from the phase 0 fixtures.

| Control | First candidate | Seen live |
| --- | --- | --- |
| `composer` | `textarea`, name `^enter a prompt` | yes |
| `run` / `stop` | `button`, name `^run\b` / `^stop$` | yes |
| `model-label` | the model shown in Run settings | UNVERIFIED |
| `thinking` | `mat-select`, name `^thinking level` | yes |
| `tool-switch` | `button[role="switch"]` by name, with `[aria-checked]` | yes |
| `schema-edit`, `schema-box`, `schema-save` | `^edit json schema`, `textarea` `^enter a json schema`, `^save the current schema` | yes |
| `system` | System instructions | UNVERIFIED |
| `temp-toggle`, `temp-marker` | Temporary chat | UNVERIFIED |
| `turn`, `turn-footer`, `thought`, `turn-menu`, `copy-markdown` | the model turn and its parts | UNVERIFIED |
| `code-show`, `code-copy` | `^show code$`, the block's copy icon | partly |
| `sources` | the numbered citation list | UNVERIFIED |
| `picture`, `picture-pending` | the image in a turn | UNVERIFIED |
| `notice`, `dialog`, `login-link`, `captcha` | as in `sel` | partly |
| `delete`, `delete-confirm` | the prompt's Delete | UNVERIFIED |
| `build-box`, `build-send`, `build-stop`, `build-edited`, `build-footer`, `build-followup`, `view-code`, `export-menu`, `export-zip` | section 4 | partly |

`REQUIRED_CONTROLS`: `composer`, `run`, `turn`. A missing one fails fast as `selector_drift`, naming it.

### 2.9 Caps and pacing

- The bridge's `RequestCaps` is one count for every client today (20 an hour, 40 a day). AI Studio gets its own instance, counted per family. The numbers are **starting guesses**; nobody knows the UI's real limits.

  | Family | An hour | A day | Env |
  | --- | --- | --- | --- |
  | All AI Studio runs | 40 | 200 | `AISTUDIO_HOURLY_CAP`, `AISTUDIO_DAILY_CAP` |
  | Neon and Pro | 30 | 120 | `AISTUDIO_PRO_*` |
  | Pictures | 10 | 40 | `AISTUDIO_IMAGE_*` |
  | Build turns | 4 | 12 | `AISTUDIO_BUILD_*` |

- **Learned limits:** the first quota notice on a model records how many runs it had that day. The cap for that model becomes 80% of that number, kept in the bridge's data folder and shown in the status route.
- A request that never reached the page is given back (`isNotAttempted`), as today.
- `Pacer`: 3 s between starts plus up to 1.5 s of jitter. `Backoff` 1, 2, 4, 8 minutes per path. A CAPTCHA pauses everything and tells him.
- Both lanes together never run more than two requests. Automated work (`auto`, `background`) holds at most one lane.

## 3. Images

The flow is the chat flow with `mode: "image"`:

1. Open `prompts/new_chat?model=gemini-nano-banana-3` (then `gemini-3.1-flash-image` when the first is out).
2. Settle the picture settings from the run panel, each read back:
   - **Aspect ratio:** a real setting here (Gemini web could only ask in words, `imagePrompt`). Asterick's `16:9`, `1:1`, `4:5`, `3:2`, `2:3` are matched to the list the page offers; one that is missing takes the nearest ratio, with note `aspect:nearest`.
   - **Resolution:** `1K`; `2K` on Nano Banana 3 when asked.
   - **Background:** `auto`, `opaque`, `transparent` (Nano Banana 3).
   - **Output format:** images only. Search and Image search off.
3. Input pictures (an edit, references) go in with `attachFiles` as it is: CDP `DOM.setFileInputFiles`, no dialog.
4. Send; watch for the picture frame, then the picture (`PICTURE_START_MS`, `PICTURE_GONE_MS`).
5. **Read the bytes inside the page** (`geminiFetchImages`' approach: fetch the `img` source, return a data URL). Check the real size: the long side must be at least 1,024 px for 1K. A smaller picture is a preview: then, and only then, press the turn's Download and take the file through `watchDownloads` (note `picture:download`); the bridge moves it out of Downloads.
6. The bridge saves it (`saveOutputs`) under `data/aistudio/<client>/` and serves it at `/v1/comma/aistudio-files/<client>/<name>`. Raise the bridge's `MAX_IMAGE_BYTES` from 10 MB to 20 MB, which is Rust's limit, so a 2K transparent PNG is not refused half way.
7. `CommaImages` in `comma.rs` takes the same `Site` as the chat client. The `chat_images` row names `comma:aistudio:gemini-nano-banana-3`.
8. **`ImageCard.tsx` does not change**, apart from its "Open in Gemini" link (`GEMINI_APP` in `parts/notes.ts`), which follows the site.
9. The chat is deleted after the file is saved. It is kept 7 days only when the read failed.
10. One picture a run. `n` pictures are `n` runs, one after the other, each counted.

Not used: Upscale, video. TTS stays on the API, outside this plan.

## 4. Build projects

### 4.1 The driver (`comma/lib/aistudio-build.ts`)

A build is a **job with a state**, not a request someone waits on.

```
starting -> running -> done -> exported
                   \-> failed | lost
```

- **Start** (`aistudio_build` with no `app_id`): open `/u/<user>/apps`, type the prompt into the start box (4.2), send. Wait until the URL is `/apps/<uuid>` and `Stop generating` shows. Record the build in `commaAiStudioBuilds` (`app_id`, `request_id`, probe hash, start time) and return `{ app_id, url, state: "running" }`. This takes under a minute.
- **Follow-up** (`aistudio_build` with `app_id`): open the app, check it is idle, type into the follow-up box (a normal textarea), send, return the same way.
- **Watch** (`aistudio_build_status`): open `/apps/<id>` if no tab shows it, and sample.
  - **Running:** `Stop generating` shows. Returns `edited` (the "Edited N files" count).
  - **Done needs a positive sign:** `Stop generating` gone on two samples 10 s apart **and** a turn footer ("Ran for …") that differs from the last one recorded. Returns the footer, the changed file names (the `N files` menu) and the turn's summary text.
  - Anything else (a login page, an error, no footer) is `unknown`, never "done".
- **Lane use:** a build holds lane B while nobody waits, for live progress. Under pressure it lets go; Asterick then asks for the status every 20 to 30 s as a `background` job. The explorer saw a build finish with its tab gone; phase 5 confirms it on purpose (close the tab mid-build).
- **Export** (`aistudio_export`): only when the state is done. Open `/apps/<id>?showCode=true`; press `Export options`; press the menu item named "Download as .zip" (found in the overlay by name); the press is wrapped in `watchDownloads`, which gives the saved path and size. Returns `{ zip_path, bytes, slug, title }`. "No download started" or "still running" is retried once after 10 s, then it is `export_failed` with a hint about Edge's ask-where-to-save setting, since an extension cannot read that setting.
- **Never pressed:** Publish, Deploy, Share, Push to GitHub, Export to Antigravity, Copy app, Remix, Restore to this version, Set up billing, any API key button. See 4.4 for how that is enforced.
- One build at a time. A second is `busy`.

### 4.2 Typing into the start box

The start box has no textbox role, so `read_page` gives it no ref. The driver does not need one:

1. Find the box in the DOM by its placeholder text or its container (probe U7 records what the element is), and take its centre.
2. `prepareTrustedInput`, a CDP click there, Ctrl+A, **one `Input.insertText`** for the whole prompt. This is the second half of `typePrompt`, unchanged.
3. **Read back:** the focused element, followed through shadow roots (`activeElement.shadowRoot?.activeElement`), by `value` or `innerText`; `composerHolds` compares it with the prompt.
4. If the box cannot be read at all, the check moves to after the send: the app's first user turn must match the probe hash, else the app is flagged and no follow-up is sent to it.
5. **The clipboard is the last resort and off by default** (`commaAiStudioConfig.clipboardPaste`). When used it is noted `type:clipboard`. It overwrites what he copied, and an extension can restore text only.

**The same fix for outside callers (phase 6):** Comma's public `type` tool takes `x` and `y` in place of `ref` and does the CDP click plus `insertText`; `key` learns `+`. Both go into `KNOWN`. And look at why `read_page` leaves out `.cdk-overlay-container`; listing it removes the x/y guessing for portaled menus.

### 4.3 The quiet sync: export, unzip, check, merge, commit

The owner's standing approval covers AI Studio exports. So the sync runs with no prompt, and its reach is kept narrow (4.4).

The folder is `C:\coding\aistudio\<slug>\` (`[aistudio] root`). It is a git repository with two branches:

- **`aistudio`:** every export, exactly as it came, one commit each. Nothing else ever commits here. It is checked out in a hidden linked worktree at `<data>/aistudio/<app_id>/export/`.
- **`main`:** his working branch, in the folder. The sync merges `aistudio` into it.

Git is then the base, the three-way merge, the rename detection, the history and the undo.

**First sync**

1. The slug comes from the app title, as `[a-z0-9-]{1,60}`. If the folder exists and is not this app's, add `-<first 8 of the app id>`.
2. `git init -b main`, then `git config core.autocrlf false` (Windows git would otherwise rewrite line endings, and the files would stop matching the export).
3. `git worktree add --orphan -b aistudio <export dir>`; unzip into it; `git add -A`; commit `AI Studio export: <title>`.
4. In the folder: `main` starts at that commit. Asterick's own ignores (`node_modules/`, `dist/`, `.env`, `.env.*`, `!.env.example`) go into `.git/info/exclude`.

**Every later sync**

1. Empty the export worktree (all but its `.git` file), unzip the new export, `git add -A`.
2. `git diff --cached --quiet` says nothing changed: **a no-op**. Only `last_sync` moves. (The explorer verified that an unchanged export has identical contents.)
3. Commit on `aistudio`. Subject `AI Studio: <first line of the turn summary>`; body: the summary, "Ran for …", the counts; trailer `AIStudio-App: <id>`. The message is passed with `-F` from a file, never on a command line.
4. **Look before touching the folder:**
   - `HEAD` is the project's work branch, and no merge or rebase is in progress. Else the state is `held` ("the folder is busy").
   - `git merge-tree --write-tree --name-only main aistudio` (git 2.38 or later; 2.56 is installed) says whether the merge is clean, and names the files that conflict, **without touching the working tree**.
   - Uncommitted edits (`git status --porcelain`) that overlap the incoming files (`git diff --name-only main...aistudio`) count as conflicts too.
5. **Clean:** `git merge --no-ff -m "AI Studio sync: <summary> (+a ~m -d)" aistudio`. State `synced`, with the commit hash.
6. **Conflict:** the folder is not touched. State `conflict`, with the file list. The export is safe on `aistudio`, and later exports stack on it, so nothing is lost while he decides.
7. **Push, opt in per project:** only when `auto_push` is on, a remote is set, the merge was clean and nothing under `.github/` changed. `git push <remote> main` with `GIT_TERMINAL_PROMPT=0`; never forced. A push that needs him fails closed and is flagged. Asterick never creates the remote.
8. The zip is moved from Downloads to `<data>/aistudio/<app_id>/zips/`, and the newest three are kept.

**Triggers:** a build or follow-up reaching done (automatic); "Sync now" on the card; the `aistudio_sync` tool. A sync never starts while the build's state is running.

**Resolving a conflict from the card**

| Choice | What runs |
| --- | --- |
| Take AI Studio (a file, or all) | start the merge; `git checkout --theirs -- <file>`; commit |
| Keep mine (a file, or all) | `git checkout --ours -- <file>`; commit. The merge is recorded, so the same change is not offered again |
| Open both | `git show aistudio:<path>` beside the working file, in `DiffView.tsx` |

**Edge cases**

| Case | Handling |
| --- | --- |
| Unchanged export | No-op (step 2) |
| Renamed, deleted or binary files | Git's own handling. A file deleted upstream that he edited is a conflict |
| Lock files (`bun.lock`, 70 KB) | Merged like any file; collapsed on the card |
| A file over 10 MB | Warned on the card |
| A file over 95 MB, or over 300 MB in all | The sync is refused whole, and flagged |
| Two apps with one title | The id suffix on the folder |
| He is on another branch, or mid-merge | `held`; the export still lands on `aistudio` |
| Logged out, CAPTCHA, selector drift | Syncing pauses and he is told. Fallback: "Import an export…" on the card takes a zip he exported by hand. He picks the project, since the zip does not carry the app id |
| A failed or empty download | Retried once, then "sync failed"; the folder is untouched |

### 4.4 Safety rules for Build and sync

1. **Allow list, not deny list.** `aistudio-build.ts` has no "press the button with this text" operation. It can press only controls named in the selector table. A test checks that no pattern in the table can match `publish|deploy|share|billing|api key|github|antigravity|unlock|upgrade|remix|restore|delete`.
2. **Unzip checks** (`crates/core/src/aistudio/zip.rs`), each a refusal of the whole export:
   - an absolute path, a drive letter or `..` (`artifacts::safe_path` already does these and the Windows reserved names);
   - **any entry whose first part is `.git`** in any letter case (a planted hook would run on the next git command);
   - a link entry; two paths that differ only by case; more than 2,000 entries; a single file or a total over the limits above, from the declared and the real sizes.
3. **Git runs with a fixed list of arguments**, no shell, and nothing from a model on the command line (the rule of `projects.rs`). Hooks are off for the sync's own commands (`-c core.hooksPath=<an empty folder>`).
4. **What the standing approval covers:** writes under `[aistudio] root` and the data folder only, made by the sync module, from a zip whose path Comma reported for an export press on a registered app in the last 5 minutes, inside his Downloads folder. The `aistudio_sync` tool takes an `app_id` and nothing else: a model cannot choose a folder or a file.
5. **`.env` is never written or committed.** A project that wants `GEMINI_API_KEY` says so on the card; he opts in, and the value goes into `.env.local`, which is ignored. The value is never logged.
6. **`.github/` changes hold an auto-push** until he confirms: a workflow written by a model would run in his repository with its secrets.
7. **The files are model output.** When a chat model later reads them, they are data, as any file is (the protocol's result framing).

### 4.5 The "AI Studio project" card

- A new part `{ kind: "aistudio_project", app_id }` in `ui/src/chat/turns.ts`, made from the result of an `aistudio_build` or `aistudio_sync` tool call. The card (`ui/src/chat/parts/AiStudioProjectCard.tsx`) reads its content live from `GET /api/aistudio/projects/{app}`, so it is right after a reload and after a sync that no chat asked for.
- **Header:** the title, "Open in AI Studio", the folder, the state (building with "Edited N files" and the elapsed time; synced; conflict; held; failed), the last sync time, the model and length of the last turn.
- **Changes:** the files of the last sync with their `+` and `-` counts (`git diff --numstat`). A file opens its diff in `DiffView.tsx`. Lock files are collapsed. Conflicts are amber, with the three choices of 4.3.
- **New dependencies** since the last sync (from `package.json`), listed before Run.
- **Buttons:** Open folder; Sync now; Ask for changes (a follow-up turn, then the sync); Run; Build check (`npm run build`, `npm run lint`); Auto-push (a switch, and the remote).
- **History:** one row per sync commit (`git log --first-parent main`).
- The Projects screen (`ui/src/projects/`) gets an "AI Studio" list of the same rows.

### 4.6 Run, through the background-process tool

- **Never automatic.** The sync writes files; it runs nothing. Run is always his click.
- Install: `npm install --ignore-scripts` in the folder, as a normal command. On `ERESOLVE`, once more with `--legacy-peer-deps` (the explorer needed it for the pricing app). If the app then fails to start for want of an install script, the card offers "Install with scripts" as its own click.
- Start: `start_process` with `npm run dev -- --host 127.0.0.1`, `ready_pattern` `Local:\s+http://`, a 60 s wait. The card shows the address, the log tail and Stop (`stop_process`; on Windows the job object ends the whole tree).
- **The permit:** `processes.rs` starts a line only with a `Permit` for exactly that line. The Run click settles `Action::Command` for the two fixed lines. The export approval does not cover running code, so the first Run asks, with "Always for AI Studio projects" (a `chat_grants` row of kind `command`, for these two lines under `[aistudio] root`).
- Stopped when the project's card asks, or with the chat, as other processes are.

### 4.7 Storage

`0053_aistudio_projects.sql` (the number after the swap's):

```sql
CREATE TABLE aistudio_projects (
    app_id     TEXT PRIMARY KEY,
    url        TEXT NOT NULL,
    title      TEXT NOT NULL,
    slug       TEXT NOT NULL,
    folder     TEXT NOT NULL,
    branch     TEXT NOT NULL DEFAULT 'main',
    state      TEXT NOT NULL,          -- building | done | synced | conflict | held | failed
    last_turn  TEXT,                   -- the footer of the last turn synced ("Ran for 19s")
    last_sync  TEXT,
    auto_push  INTEGER NOT NULL DEFAULT 0,
    remote     TEXT,
    session_id INTEGER                 -- the chat that started it, if any
);
CREATE TABLE aistudio_syncs (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id    TEXT NOT NULL REFERENCES aistudio_projects(app_id),
    at        TEXT NOT NULL,
    status    TEXT NOT NULL,           -- noop | synced | conflict | held | failed
    summary   TEXT,
    added INTEGER, modified INTEGER, removed INTEGER,
    conflicts TEXT,                    -- JSON array of paths
    export_commit TEXT, merge_commit TEXT,
    zip_bytes INTEGER, error TEXT
);
```

No snapshot of hashes: the `aistudio` branch is the snapshot.

## 5. API or UI: which job goes where

The two lanes:

| | Official API (`gemini:<id>`, `GEMINI_API_KEY`) | AI Studio UI (`comma:aistudio:<id>`) |
| --- | --- | --- |
| Speed | 1 to 5 s, no browser | 2 to 25 s plus about 3 s of page work; Edge must be open |
| Free limits (his key) | Flash-Lite 500 a day; Hydrogen and the Flash models 20 a day; **Neon, Pro, pictures: 0**; grounding 429 | No counter seen; unknown; guarded by 2.9 |
| At once | The provider's own limit | Two lanes, serial; automated work holds one |
| Strong at | Short, structured, unattended, many | The best models, pictures, Search with sources, Build |

The rule: **the UI for quality and for what the API has at limit 0; the API for short structured work in bulk.** A job that sends several calls at once (`parallel = 3`) never has a UI step first: the UI is paced (`CostClass::Paced`), so it would run them one at a time.

Routes after the cutover. The owner's rules hold throughout: Claude is Sonnet or Opus, never Haiku; a judge is never the writer, never weaker than the writer, never a light model; the judge route does not fall back.

| Job | Route | What changes |
| --- | --- | --- |
| reply, quote (writers) | `relay:claude:sonnet`, `comma:aistudio:gemini-4-neon`, `gemini:gemini-3.5-flash`, `gemini:gemini-3.1-flash-lite`, `gemini:gemini-3.5-flash-lite` | Neon moves from Gemini web to AI Studio, in the same place. Where the job already asks for JSON, it passes a schema (2.5) |
| check (the second reader, the judge of replies) | `relay:claude:opus`, **`comma:aistudio:gemini-pro-latest`**, `gemini:gemini-3.5-flash` | New second step. On 2026-12-14, 40 replies were skipped because check ran out of Flash quota (20 a day). Pro in the UI is full-size, free, and not the writer. By `may_judge` it judges what Neon or the API wrote, never Sonnet's text: with Sonnet writing the judge is still Opus or nobody |
| judge (the reviewer) | `relay:claude:opus` | Nothing. It never falls back |
| chat, Auto route | his saved route (gpt-oss, Sonnet, Nemotron, Flash-Lite, glm) | Nothing. A saved route is his; `suggest.rs` may offer Neon after Sonnet |
| chat, pinned | `comma:aistudio:gemini-4-neon`, `gemini-4-hydrogen`, `gemini-pro-latest`, `gemini-3.8-flash`, `gemini-3.5-flash-lite` in the picker's "AI Studio" group | 14 pins move. Tools at every thinking level |
| image | `comma:aistudio:gemini-nano-banana-3`, `comma:aistudio:gemini-3.1-flash-image` | Was `comma:gemini-web` |
| vision | `gemini:gemini-3.5-flash-lite`, `gemini:gemini-3.5-flash`, then Nemotron VL | Nothing now. `comma:aistudio:gemini-3.8-flash` can be a later last step |
| study, post, shiplog, learn | as they are | Nothing |
| private chat, other | `glm` only | Nothing. AI Studio is cloud; the privacy guard treats it as Gemini web was treated |
| the worth step, classifying, other short JSON | `gemini:gemini-3.5-flash-lite` with `responseSchema`, then `comma:aistudio:gemini-3.5-flash-lite` with a schema | The UI is the stand-in when the API answers 429 |
| answers that need Search with sources | `comma:aistudio:*` only | The API does not ground on his key |
| Build | the `aistudio_build` tool | No API has it |

Code and file changes for these: `REPLY_ROUTE`, `CHECK_ROUTE` and `Purpose::Image` in `config.rs`; `reply`, `quote`, `check` comments and `[chat] models` in `asterick.toml`; the saved `check` override in the database is his (Opus, then Flash) and is not rewritten, so the new second step is offered through `suggest.rs`.

## 6. The API shapes

### 6.1 Comma tools (additions to `KNOWN` in `box`)

```ts
aistudio_chat:   ['prompt', 'system', 'model', 'thinking', 'mode', 'images', 'search', 'schema', 'chat_id', 'keep_chat',
                  'aspect_ratio', 'resolution', 'background', 'user', 'request_id', 'deadline_ms', 'priority', 'partials'],
aistudio_cancel: ['request_id'],
aistudio_models: ['refresh', 'user'],
aistudio_status: [],
aistudio_health: ['refresh', 'user'],
aistudio_forget: ['chat_id'],
aistudio_snapshot: [],
aistudio_reset:  [],
aistudio_build:  ['prompt', 'app_id', 'images', 'user', 'request_id', 'deadline_ms'],
aistudio_build_status: ['app_id', 'user'],
aistudio_export: ['app_id', 'user', 'request_id'],
```

Values: `thinking` off, low, medium, high; `mode` text, image; `resolution` 1K, 2K; `background` auto, opaque, transparent; `aspect_ratio`, `priority`, `partials` and the `deadline_ms` bounds as for `gemini_web`. `aistudioArgsRefusal(tool, raw)` in `aistudio-rules.ts` is the tools' own check, as `geminiArgsRefusal` is. Each tool is added to `BrowserToolName` in `jobs/packages/shared/src/agent.ts`, to `UNQUEUED_TOOLS` and the `switch` in `comma/lib/tools.ts`.

The result of `aistudio_chat` (the text of the tool reply, as JSON):

```json
{ "text": "…", "json": {}, "images": ["data:image/png;base64,…"],
  "sources": [{ "title": "…", "url": "…" }],
  "model": "gemini-4-neon", "model_label": "Gemini 4 Neon",
  "thinking_asked": "off", "thinking_applied": "minimal", "search_applied": false,
  "ui_seconds": 7.4, "finish": "stop", "chat_id": "", "chat_url": "",
  "notes": ["temp:on"], "paths": ["type:script", "send:script"],
  "timings": { "queued": 0, "open": 900, "settings": 400, "type": 60, "send": 120, "answer": 7600, "read": 80, "total": 9300 } }
```

### 6.2 Bridge routes (`jobs/apps/api/src/aistudio.ts`, wired in `app.ts`)

| Route | Body | Reply |
| --- | --- | --- |
| `POST /v1/aistudio/chat` | `{ client, request_id, messages \| prompt, mode, model, thinking, search, schema, conversation, keep_chat, images, aspect_ratio, resolution, background, priority, deadline_ms, stream }` | SSE `progress`, `delta`, `done`, `error`, the contract of `/v1/gemini/chat`; or one JSON body |
| `POST /v1/aistudio/cancel` | `{ client, request_id }` | `{ ok }` |
| `POST /v1/comma/call` | tools `aistudio_*` | as for `gemini_*`: the same client check, caps for `aistudio_chat` only |
| `GET /v1/comma/aistudio-status` | | lanes, pause, drift, health, caps, learned limits, cleanup |
| `POST /v1/comma/aistudio-reset` | | lanes freed |
| `GET /v1/comma/aistudio-files/:client/:name` | | a picture |
| `POST /v1/aistudio/builds` | `{ client, request_id, prompt, app_id?, images? }` | `{ ok, build: { app_id, url, state } }` |
| `GET /v1/aistudio/builds/:app_id` | | `{ state, edited?, turn?: { ran_for, files, summary } }` |
| `POST /v1/aistudio/builds/:app_id/export` | `{ client, request_id }` | `{ ok, zip_path, bytes, slug, title }` |

Shared with the Gemini routes, not copied: `parseChatBody` (given the list of passed fields), `flattenMessages`, `ladder`, `SeenIds`, `DeltaFeed`, `ProgressBoard`, `shapeReply`, `resolveImages`, `saveOutputs`. `runGeminiWeb` becomes `runSiteChat(deps, site, …)`, with `runGeminiWeb` kept as a call of it.

### 6.3 Asterick

- `[aistudio]` in the config: `via` (`aistudio` or `gemini-web`), `root`, `user`, `tool_channel` (`text` or `schema`), `timeout_seconds`. The bridge address and the client name come from `[neon]` and `[comma]` as today.
- `CommaClient` and `CommaImages` hold a `Site`. It decides the path (`/gemini/chat` or `/aistudio/chat`), the model text (a picker name or an id), the thinking words (Off is sent for AI Studio), the files address, and the extra body fields (`search`, `schema`, `conversation`). The reader, `once_more`, `NOT_AGAIN`, `first_text` and `sources_of` are shared.
- Server routes in a new `crates/server/src/aistudio.rs`: `GET /api/aistudio/health`, `/status`; `GET /api/aistudio/projects`, `/projects/{app}`, `/projects/{app}/diff`; `POST /projects/{app}/sync`, `/resolve`, `/ask`, `/run`, `/stop`, `/push`; `PATCH /projects/{app}`; `POST /api/aistudio/import`.
- Core: `crates/core/src/aistudio/{mod,zip,git,sync,watch}.rs`, `crates/core/src/store/aistudio.rs`, `crates/core/src/tools/aistudio.rs` (`aistudio_build`, `aistudio_sync`).

### 6.4 The contract test

`jobs/apps/api/test/comma-contract.test.ts` imports `KNOWN` and `unknownArgs` from Comma itself. Extend it:

1. Every `aistudio_*` tool through `/v1/comma/call`, with the arguments Asterick and Relay send and with none.
2. `/v1/aistudio/chat` with Asterick's body (messages, stream, schema, search, thinking `off` and `medium`), the auto client's picture body, and Relay's legacy prompt body; `/v1/aistudio/cancel`; the three build routes; the status and reset routes.
3. For every call the bridge made: `unknownArgs(tool, args)` is empty and `aistudioArgsRefusal(tool, args)` is null. Each `aistudio_chat` carries a `request_id`, and one the bridge stopped waiting for is cancelled (the existing case, for the new tool).
4. **One fixture, checked from both sides.** The bodies Asterick sends live in `jobs/apps/api/test/fixtures/asterick-aistudio-chat.json` and `-image.json`. The contract test posts them; a Rust test in `comma.rs` asserts that `body()` builds exactly them. A field added on one side fails on the other.
5. `comma/known-args.json` and Relay's `src/comma_known_args.json` are regenerated by `node comma/scripts/known-args.mjs`. Comma's tests already fail while either copy is stale.

## 7. The phases

Each phase ships alone, leaves the app working, and names its live budget. A "prompt" below is one AI Studio run. All live tests go through Comma's own `aistudio_*` tools, never through Claude in Chrome.

### Phase 0: ground and probes (0 prompts)

- **Moves:** `lane-queue.ts`, `chat-registry.ts`, `site-rules.ts`, with the old files re-exporting (1.1). The Gemini tests pass unchanged; that is the whole check.
- **Read-only tools:** `aistudio-selectors.ts`, `aistudio-page.ts` with `aiHealth` and `aiSnapshot` only, `aistudio-rules.ts` (urls, args), and the tools `aistudio_health`, `aistudio_snapshot`, `aistudio_models`.
- **Probes U1 to U10** (section 8), answered by opening pages and menus and running nothing.
- **Fixtures** from the snapshot tool, personal parts blanked, under `comma/lib/fixtures/`: `aistudio-new-chat.html`, `-run-settings.html`, `-thinking-open.html`, `-schema-dialog.html`, `-done.html` and `-done-search.html` (from the explorer's saved prompts, which cost nothing to reopen), `-json.html`, `-image.html`, `-library.html`, `-delete-dialog.html`, `-apps-home.html`, `-app-idle.html`, `-app-code.html`, `-export-menu.html`, `-unlock-dialog.html`.
- **Tests:** `aistudio-health.test.ts` (ok and drift fixtures), `aistudio-rules.test.ts` (args, the thinking map of 2.2 on level lists and on a budget, the model url). Contract test: the three tools.
- **Done when:** section 8 is filled in with answers, and the selector table of 2.8 has no UNVERIFIED row left for chat.

### Phase 1: plain chat (8 prompts)

- **Comma:** `site-runner.ts`, `aistudio-web.ts`, `aiAct`, `aiWatch`, `aiRead`, the wrapped-copy read. `aistudio_chat` in text mode: open by URL, model read back, thinking, Search on or off, type, send, watch, read text and sources. Temporary chat or registry delete (1.3). `aistudio_cancel`, `_status`, `_forget`, `_reset`.
- **Bridge:** `aistudio.ts`; `/v1/aistudio/chat`, `/cancel`, status, reset; caps (2.9); `runSiteChat`.
- **Asterick:** `Site`; `HopSpec` reads `comma:aistudio:<id>` and gets `site()`; `Thinking::Medium`; `CommaClient` with a site; the picker group "AI Studio (beta)"; `[aistudio]`; health and status routes; the UI's `"medium"`. **No route changes and no migration:** a chat is pinned by hand.
- **Tests:** `aistudio-flow.test.ts` on `aistudio-fake-page.ts` and `fake-chrome.ts`:
  - the caller's promise resolves before the first delete click;
  - an unknown model fails before typing; a thinking level not offered is noted, not failed;
  - done needs the footer; a page with no `Stop` and no footer is not done;
  - Search left on by the page is switched off when not asked;
  - a repeat `request_id` types nothing twice; a service-worker restart in phase `sent` returns the answer;
  - delete refuses on a URL mismatch, a probe mismatch and a wrong dialog; a failed delete is not forgotten;
  - a tab that left the site is not navigated back.
  Bridge: `aistudio-chat.test.ts` (caps, refund, the id, cancel on abort). Rust: the parser, `site()`, `level()` sending `off`, the body fixture. Contract test as 6.4.
- **Live (8):** Flash-Lite at off; Neon at high; Hydrogen at medium; Pro at low; one question with Search on (sources arrive); one 600-word answer (does the text stream?); a cancel mid-answer; a service-worker reload mid-answer. Then check that his library holds none of the eight.
- **Done when:** a chat pinned to `comma:aistudio:gemini-4-neon` answers in the app, with its level applied and its chat gone from the library.

### Phase 2: tools at every level, JSON, the channel A/B (8 prompts)

- **Comma:** `system` (the System instructions field), `schema` (the dialog) and the JSON read.
- **Bridge:** `schema`, `system`, validation of the JSON against the schema, `bad_json`.
- **Asterick:** `answer_only` for `GeminiWeb` only; `ChatRequest.schema`; `text_tools::read_envelope`; `tool_channel`; `AISTUDIO_PROMPT_CHARS`; the check and worth jobs pass their schemas. Optional: the four thinking words on the API lane.
- **Tests:** the envelope reader (calls, a bad arguments string, an answer with calls empty, both present); the router test that an AI Studio step at High is sent the tools while a Gemini web step is not; schema hash unchanged means the dialog is not opened; `bad_json` moves the route on.
- **Live (8):** a two-step tool turn on the text channel at off, and one at high (4 prompts); the same task on the schema channel, with the 60-line `write_file` round trip (3); one JSON job with a schema on Flash-Lite (1). Record seconds per step outside the model's time, and decide 2.4 and 2.3 from the numbers.
- **Phase 2b, only if that number is over 4 s (6 prompts):** conversations as in 2.3 (`chat_id`, the drift check, the bridge's prefix map). Tests: same, ahead, changed, gone.
- **Done when:** a pinned AI Studio chat edits a file through the tools at High, and the A/B decision is written into this document.

### Phase 3: pictures (6 prompts)

- **Comma:** `mode: "image"`: the picture settings, `attachFiles`, the picture watch, the in-page fetch, the size check, the Download fallback.
- **Bridge:** pictures saved and served; `MAX_IMAGE_BYTES` 20 MB; the picture caps.
- **Asterick:** `CommaImages` with a site; the card's site-aware link; the image tool's words.
- **Tests:** fixtures `aistudio-image.html` and a pending one; aspect matching and `aspect:nearest`; a preview-sized picture takes the Download path; a failed read keeps the chat 7 days.
- **Live (6):** Nano Banana 3 at 1:1; at 16:9; transparent background (the file is a PNG with alpha); one edit from an input picture; Nano Banana 2 once; one with the chat's Draw flow end to end in the app (the picture develops on its card).
- **Done when:** a picture asked for in a chat, with the image route set by hand to the AI Studio step, shows on its card and its chat is gone from the library.

### Phase 4: the cutover (4 prompts, plus 1 on Gemini web)

- **Asterick:** migration `0052_aistudio_swap.sql`; `REPLY_ROUTE`, `CHECK_ROUTE`, `Purpose::Image`; `asterick.toml` (routes, `[chat] models`, comments, `[aistudio]`); the nine files of 1.4 on `site()`; `rules.rs` warning for old ids; the kill switch `via = "gemini-web"`; the picker drops the Gemini web group and "(beta)"; `DriftBanner.tsx` and `useCaptchaCleared.ts` read the AI Studio status; `agent.rs` `neon_high` and the Artifact notes decided case by case (1.7).
- **Relay:** 1.6, in its own repository.
- **Tests:** the migration on a copy of the real database (14 pins move, the score row is carried, a second run changes nothing, an Undo of an older revision still validates); the kill switch maps ids back; `may_judge` for the new check step (Pro may judge Neon's text, not Sonnet's); the routing rules on the new defaults.
- **Live (4 + 1):** one reply drafted by Neon and checked by Opus; one check answered by Pro with Opus forced off; one old pinned chat continues after the migration; one picture on the default image route. Then flip `via = "gemini-web"`, send one prompt (it is answered by Gemini web), and flip back.
- **Done when:** nothing in the app names Gemini web, and one line in the config brings it back.

### Phase 5: Build and the sync (2 prompts)

- **Comma:** `aistudio-build.ts` (start, follow-up, status, export), the builds store, the allow-list test.
- **Bridge:** the three build routes; the build cap.
- **Asterick:** `crates/core/src/aistudio/` (zip, git, sync, watch); the tools `aistudio_build` and `aistudio_sync`; migration `0053_aistudio_projects.sql`; the server routes; the card with header, changes, diff, history, Open folder, Sync now, Ask for changes.
- **Tests (Rust, real git in a temp folder):**
  - a first sync makes the repository, both branches and the excludes;
  - an unchanged export is a no-op;
  - a two-file change is one merge commit holding those two files;
  - a local edit elsewhere merges clean; a local edit on the same lines is a conflict **and the folder's tree hash is unchanged**; an uncommitted overlapping edit is a conflict; a file deleted upstream that he edited is a conflict; a rename is a rename;
  - each refusal of 4.4 rule 2, one zip per case; a CRLF file stays byte for byte;
  - a commit message holding quotes, newlines and `$(…)` is stored as text;
  - `held` on another branch and mid-merge.
  Comma: the status needs the positive footer; export is refused while running; a page that logged out is `unknown`.
- **Live (2):** export the explorer's bodycam app (**0 prompts**): first sync, 36 files, `npm run build` passes in the folder by hand. Export again: a no-op. One small follow-up on it ("change the device ID"): the sync lands by itself with one or two files. One new tiny app from the start box, which proves 4.2. During the follow-up, close the tab on purpose and confirm the status still reaches done.
- **Done when:** a follow-up asked from the card ends as a commit in `C:\coding\aistudio\<slug>\` with nobody touching anything.

### Phase 6: conflicts, Run, push, and Comma's input fix (2 prompts)

- **Asterick:** the conflict choices on the card; Run and Build check through `start_process`, with the permit and its grant; the new-dependencies list; the push switch with the `.github/` hold; "Import an export…"; the Projects screen list.
- **Comma:** `type` with `x` and `y`, `key` with `+`, `read_page` listing overlay menus; `KNOWN` and both known-args copies.
- **Tests:** each conflict choice ends in the right tree; a push is not tried with the switch off, with no remote, or with a `.github/` change; Run refuses without a permit; the install line carries `--ignore-scripts`; the contract test for `type`.
- **Live (2):** edit a file locally, then ask AI Studio to change the same lines: the card goes amber and both choices work (2 prompts, one per choice, or one prompt and a reset). Run the bodycam app from the card and open its address. Push to a private scratch remote he makes.
- **Done when:** a conflict is resolved from the card, the app runs from the card, and a push happens only where he switched it on.

### Phase 7: hardening, then the deletion (8 prompts)

- Learned limits and their status line; the health check every 6 hours while in use (no prompt); a one-prompt canary on Flash-Lite only after a degraded health or 24 hours with no successful run.
- The reply score of `comma:aistudio:gemini-4-neon` measured again (8 drafts, judged as the bake-off was), replacing the carried one.
- A drift drill: break one selector in a fixture, see the loud failure, fix it in the table.
- Then, on the conditions of 1.7, the deletion commit, and the same in Relay.

## 8. What nobody has seen yet (the phase 0 probes)

All of these are answered by looking, with no run:

| # | Question | Decides |
| --- | --- | --- |
| U1 | Is there a Temporary chat toggle? What marks it on, before and after a send? Does it survive a reload? | 1.3 |
| U2 | Where is a prompt deleted (its own menu, the library row)? What does the confirm dialog say? | 1.3 |
| U3 | Per model on the picker: is thinking a level list (which levels) or a toggle and a budget (what range)? | 2.2 |
| U4 | How is System instructions opened and typed? Does it persist into the next new chat? | 2.3 |
| U5 | With Structured outputs on, are Search and the other switches disabled? Does the schema dialog take `anyOf`? | 2.4, 2.6 |
| U6 | Does a model turn's menu have "Copy as Markdown" or the like? | 2.7 |
| U7 | What element is the Build start box (a `div[contenteditable]`, a custom element, a shadow root)? Can its text be read? | 4.2 |
| U8 | Do run settings (thinking, Search, schema) carry over to the next new chat on the same tab? | 2.7 |
| U9 | Which aspect ratios and resolutions do the two picture models list? Is the `img` in a turn full size? | 3 |
| U10 | Is the export menu in `.cdk-overlay-container`, and what are its item names? | 4.1 |

**Answers (2026-12-15, by snapshot and live runs; fixtures under `comma/lib/fixtures/aistudio-*.html`):**

| # | Answer |
| --- | --- |
| U1 | **Yes.** "View more actions" -> menu item "Toggle temporary chat". The marker is `ms-incognito-mode-indicator` ("Temporary chat · Your conversation won't be saved automatically"). It persists across navigations in the same tab. Every live run so far was Temporary and none reached the library |
| U2 | "Delete prompt" is in the same "View more actions" menu, on a saved prompt. The confirm dialog is still unseen: no run has left a prompt to delete |
| U3 | **A level list everywhere**, as `mat-option`s inside the `mat-select` popover (not the overlay container). Neon and Hydrogen: Low, Medium, High, Extra High (no Minimal, so off goes to Low with a note). Flash-Lite: Minimal, Low, Medium, High. No budget control seen |
| U4 | The Run settings card "System instructions" opens a side panel with a textarea. Its text does **not** carry into the next new chat, and no saved instruction was left behind. The text is put in front of the prompt by default (`system:in-prompt`); the field is one flag away |
| U5 | Open: the schema dialog could not be driven (2.4) |
| U6 | "Copy as Markdown" exists, as a **prompt-level** item in "View more actions" (not per turn). It is read through the wrapped copy and used only when its tail matches the DOM read |
| U7 | `[contenteditable="plaintext-only"][aria-label="What do you want to build today?"]` |
| U8 | System text and Structured outputs reset on every new chat in the same tab; thinking and the switches are set on every request anyway |
| U9 | Nano Banana 3: "Aspect ratio" and "Resolution" are selects; "Background" and "Output format" are radio groups; there is an "Image search" switch. The option lists and the turn's `img` are read in phase 3 |
| U10 | Phase 5 |

Also seen live: Run and Stop are one button whose label changes; a thinking model's thoughts are their own turn before the answer; the run time is a ticking pill (`ui_seconds`); answers stream (3.8 Flash grew from 45 to 3,823 characters over about 6 s); list items sit in `ms-cmark-node` wrappers (`ol > ms-cmark-node > li`).

Settled only by a live test, in the phase named: whether long answers stream (phase 1); the UI's real limits (never fully; learned in use); whether a build survives its tab on purpose (phase 5); typing time for a 60,000-character prompt (phase 2).

## 9. Risks that remain

- **Unknown UI limits on his main Google account.** Start low, learn from the first notice, keep automated work to one lane, and keep the API as the bulk lane. This is automated use of a UI; the volume should stay near what a person could do.
- **A UI redesign.** One selector table, health that names what is missing, loud `selector_drift`, the API and Sonnet behind it on every route.
- **Edge must be open,** with Comma connected. As today: `comma_offline` moves the route on.
- **A wrong auto-merge is still a merge.** It is one commit; `git revert` undoes it, and the card's history links to it.
- **Run executes generated code.** Scripts off at install, his click every time, the address bound to this machine.
