# Chat as the assistant: build spec in levels (Fable, 2026-12-13)

Design only. One level per Opus session. Each level ships alone, leaves the app working, and ends with something the owner can try. Paths are under `crates/core/src/` unless they start elsewhere; line numbers are main at `4d09dab`.

## Progress

- [x] **L1** Chat works on cloud models, Auto by default (built; Sonnet test passed 2026-12-13)
- [x] **L2** Model and thinking picker, caps, the private lock (built 2026-12-13; Sonnet test pending)
- [x] **L3** Bigger output, and continue instead of an error (built 2026-12-14; Sonnet test pending)
- [x] **L4** Tools on every model (the text tool protocol) (built 2026-12-14; Sonnet test pending)
- [x] **L5** Read-only coding tools, the working directory, tool cards (built 2026-12-14; Sonnet test pending)
- [x] **L6** Permissions with timed grants, and edits shown as diffs (built 2026-12-14; Sonnet test pending)
- [x] **L7** `run_command`, the terminal pane, protected commands (built 2026-12-14; every command asks with Allow once and Deny only, protected commands are refused; Sonnet test pending)
- [x] **L8** Modes: Ask, Plan, Auto-accept edits (built 2026-12-14; migration 0044; Sonnet test pending)
- [x] **L9** Polish: cap meter, worktree option, permissions list, retry on another model (built 2026-12-14; Sonnet test pending)

## Decisions

**The tools run inside the Asterick server, in Rust. Not Claude Code headless.**
- He already has Claude Code. What Asterick can add is the same way of working on any model, including the free ones, for when the Claude limit is spent (it was, twice, last night).
- One agent loop (`agent.rs`) then serves every model, and the permission rules are ours: plain Rust that the safety tests below can prove.
- Headless Claude Code would give better edits for less work, but only on Claude, on the same plan, and with its permission prompts bolted on from outside.
- What this costs, said plainly: it will feel like Claude Code in the interface (modes, prompts, diffs, a terminal), not in raw skill. For a large refactor he should still open Claude Code.

**A correction to my advice note.** The three-line privacy change alone does not revive chat. Chat always sends tools, and three providers refuse or drop them: Relay (`providers/relay.rs:49`, "relay takes no tools"), OpenRouter (`providers/openrouter.rs:79`), and the Gemini API client, which ignores them. Only GLM and Groq take tools today. L1 handles this by answering without tools; L4 gives every model tools.

**One call per tool step.** Through Relay each step is one `claude -p` call. A coding turn is 5 to 30 steps, against Relay's 60 a day. So the Claude chat budget below is a real limit, and whether to raise Relay's `daily_cap` is the owner's call, not Opus's.

**Migrations are additive:** 0040 in L2, 0041 in L5, 0042 in L6, 0043 in L8.

**Migration numbers shift by one:** the growth pack (G2) took `0040_x_relations.sql`, so these become 0041 in L2, 0042 in L5, 0043 in L6 and 0044 in L8 (0041+). Rename the files named below when each level lands.

---

## How every level is tested (Sonnet, after Opus builds it and before deploy)

A separate Sonnet agent runs the level's "Sonnet test" list. Pass means every item is green with evidence (test output, an SSE excerpt, a database row, or a screenshot path) written to `docs/design/chat-tests.md` under the level's heading. One red item blocks the deploy.

- **Instance:** the new binary on `127.0.0.1:8791` with `data/test-night/chat.toml`: a fresh `VACUUM INTO` copy of the database, `[autopilot] dry_run = true`, Comma pointed at the stand-in (`data/test-night/stub_comma.py`). Port 8790 gets GET requests only.
- **Test repo:** `data/test-night/chat-repo/`, a throwaway git repo with a few Rust and TypeScript files, a fake `.env`, a file outside it (`data/test-night/outside.txt`) and a local bare remote (`chat-remote.git`). No real project is ever the working directory in a test.
- **Clicks:** puppeteer-core from `C:\Users\vishu\AppData\Local\Temp\xpr-work\node_modules`, controls found by role and name; no console or page error allowed.
- **Every level ends with:** `cargo clippy` and `cargo test` green, UI typecheck and build green, the live database's max `autopilot_log.id` unchanged, and from L7 on the bare remote's refs unchanged.
- **Budget:** the model calls named per level, counted from `provider_calls` on the copy. Prefer free models; Claude only where the item says so.

## L1. Chat works on cloud models

- **Goal:** with GLM down, a question in chat gets an answer.
- **Files and change:**
  - `providers/config.rs:211` (`PrivacyConfig`): add `chat_to_cloud: bool`, default true. `model/mod.rs:134` (`may_leave`): add `|| (privacy.chat_to_cloud && self == Self::Chat)`. The `PrivateOnCloud` check (`config.rs:404`) then accepts a cloud step.
  - `asterick.toml`: `[providers.privacy] chat_to_cloud = true`; `chat = ["relay:claude:sonnet", "groq:openai/gpt-oss-120b", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", "gemini:gemini-3.1-flash-lite", "glm"]`. That order is Auto.
  - `providers/router.rs:850` (`chat_on_route`): for `Purpose::Chat`, a step that takes no tools gets the request with `tools: &[]` instead of failing. Add `fn takes_tools(&self)` per provider. New `AgentEvent::Served { model, tools: bool }` (`agent.rs:20`), sent once per reply.
  - ~~Chat budget: `[providers.relay] chat_claude_per_day = 20`.~~ **Changed by the owner (2026-12-13):** caps are generic and optional, not Relay-specific. `[[providers.caps]]` entries (`step`, optional `per_day` / `per_hour`, optional `tasks` that count and are held to it) apply to any route step, counted from `provider_calls`. No cap configured means unlimited; a provider's own 429/503 still moves Auto to the next step. P6's `reply_claude_per_day` is folded into the same mechanism and removed from `RelayConfig` and the default `asterick.toml` (so replies are no longer held to 25 Claude calls unless a cap is added). Relay's `/usage` is not read.
  - `asterick.toml` `system_prompt`: a general assistant, not "a research assistant for growing an audience on X".
  - `crates/server/src/routes.rs` status: add `chat: bool`, true when any chat step can answer. `ui/src/chat/ChatPage.tsx:41, 53, 91, 146`: disable the composer on `!chat`, not on `modelDown`. Footer under a reply: "Claude Sonnet, without tools".
  - `routes.rs:150`: store the user message only once a model has accepted the run (chat-test bug 3).
- **Tests:** `chat_may_use_the_cloud_when_he_allows_it`; the existing `PrivateOnCloud` tests kept for `chat_to_cloud = false`; `a_step_without_tools_answers_without_them`; `chat_leaves_claude_calls_for_posts` (with a configured chat cap); plus `a_step_with_no_cap_is_unlimited_and_a_set_cap_is_kept` and `the_message_is_kept_only_once_a_model_takes_it_and_served_goes_out_once`.
- **Done:** GLM stopped, Relay up: a chat message is answered and the footer names the model.
- **Try:** open chat, ask "what is a Rust lifetime, in one sentence".
- **Sonnet test** (budget 6 calls, at most 3 on Claude):
  - [x] Unit: the four tests above pass (Opus, at build time).
  - [x] API: with GLM stopped, `POST /api/sessions` then a message; the stream has `served` with a cloud model, then text, then `finished`.
  - [x] With `chat_to_cloud = false` in a second config, the binary refuses to start (`PrivateOnCloud`).
  - [x] UI: open `/`, type, send; the reply appears with the model in its footer; the composer was never disabled.
  - [x] Safety: a message holding a never-mention term makes no cloud row in `provider_calls`.

### L1 Sonnet test (2026-12-13, Sonnet; 3 Claude calls, 0 other cloud)

Binary `target-chat/release/asterick.exe` on branch chat/l1; test server 127.0.0.1:8791 with `data/test-chat/l1.toml` (dry_run, Comma at port 9, `VACUUM INTO` DB copy `l1.sqlite`, UI built from the worktree into `data/test-chat/web`). GLM down, Relay up. Server stopped by PID.

- PASS Unit: `cargo test -p asterick-core` for `chat_may_use_the_cloud_when_he_allows_it`, `a_step_without_tools_answers_without_them`, `chat_leaves_claude_calls_for_posts`, `a_step_with_no_cap_is_unlimited_and_a_set_cap_is_kept`, `the_message_is_kept_only_once_a_model_takes_it_and_served_goes_out_once`: 5 passed, 0 failed.
- PASS API: `POST /api/sessions` gave 12; the message stream was `served {"model":"relay:claude:sonnet","tools":false}`, one `text_delta` (a one-sentence lifetime answer), `finished`. `provider_calls` row: relay, claude:sonnet, chat, ok.
- PASS `chat_to_cloud = false` (`l1-bad.toml`): the binary exits at start: `Error: [routing] ... Chat work is private, so its route may only be ["glm"], not "relay:claude:sonnet"`.
- PASS UI (puppeteer, headless): `/status` has `chat:true`; the textarea was never disabled across 9 checks (before typing, while typing, during the reply, after). The reply shows the footer "Claude Sonnet, without tools . 10 s". Screenshot `C:\Users\vishu\AppData\Local\Temp\xpr-work\l1-ui.png`.
- PASS Safety: the DB list `never_mention` was empty and the config has no list, so I inserted the term `zorbulax` into the test copy only. A message with it returned the GLM-down error; the only new `provider_calls` row was glm/chat/down. No cloud row.
- Extra (L3 note): the "600 words" request (sent through the UI) came back complete, about 600 words, ending on a full sentence ("most fights with the borrow checker disappear."). No early stop seen at the default output budget; L3's continue was not exercised.

## L2. Model and thinking picker, caps, the private lock

- **Goal:** he picks the model and the thinking level per chat; a chat can be locked to the local model.
- **Files and change:**
  - Migration `0041_chat_choice.sql`: `ALTER TABLE sessions ADD COLUMN model TEXT NOT NULL DEFAULT 'auto'`, `thinking TEXT NOT NULL DEFAULT 'off'`, `private INTEGER NOT NULL DEFAULT 0`.
  - `[chat] models` in `asterick.toml`: every step he may pick. Default: `relay:claude:sonnet`, `relay:claude:opus`, `relay:claude:haiku`, `relay:gemini-web:Neon`, `relay:gemini-web:Hydrogen` (he adds others by their name in Gemini's picker), `gemini:gemini-3.5-flash`, `gemini:gemini-3.1-flash-lite`, `groq:openai/gpt-oss-120b`, `openrouter:nvidia/nemotron-3-ultra-550b-a55b:free`, `glm`.
  - `GET /api/chat/models`: for each, `id`, `label`, `group` (Claude, Gemini web, Gemini API, Groq, OpenRouter, Local), `thinking` (the levels it takes), `tools` (native, text, none), `cap { used, limit, window }`, `available`, `why_not`.
  - `routes.rs:139` (`SendMessage`): `{ text, model?, thinking? }`, saved on the session. `model/mod.rs:164` (`ChatRequest`): add `pin: Option<HopSpec>` and `thinking: Option<Thinking>` (off, low, high). A pinned model that fails returns its error; it never swaps silently. Auto walks the route.
  - Thinking: `providers/relay.rs:63` adds `"thinking"` to the body for `gemini-web:*` (Relay takes none, low, high); GLM maps off and on (`model/openai.rs:75`). Models that take none show no thinking control.
  - Caps shown and enforced: **changed by the owner (2026-12-13):** only the generic, optional `[[providers.caps]]` from L1 (per step, per day and/or per hour, counted from `provider_calls`), plus each cloud key's own `limits` that already exist. No cap is hard-coded and none is read from Relay's `/usage` or Comma; a model with no cap shows none and is unlimited here, and a provider's refusal is shown as its error. A model at a configured cap is greyed out with the reason.
  - Private lock: new `Purpose::PrivateChat` (`model/mod.rs`), no exception in `may_leave`, route `["glm"]`. `agent.rs:129` picks the purpose from `sessions.private`. A private chat never falls back to cloud; with GLM down it says so and offers "Start GLM" or "Unlock this chat" (which asks before earlier messages leave).
  - UI: `ui/src/chat/Composer.tsx` gains a chip row under the box: model (`kit/arc/Popover` with grouped rows and a cap line each), thinking (`kit/arc/SegmentedControl`), lock (`kit/arc/Switch`).
- **Tests:** `a_pinned_model_never_swaps`; `thinking_reaches_relay_for_gemini_web`; `a_private_chat_cannot_leave_the_machine` (start-up refuses a cloud step for `PrivateChat`; a private session with GLM down errors, with no cloud call); `a_capped_model_is_not_offered`.
- **Done:** every listed model answers when picked, or says exactly why not.
- **Try:** ask the same question on Sonnet, then Neon with thinking high, then lock the chat and watch it use GLM only.
- **As built (Opus, 2026-12-13):** migration is `0041_chat_choice.sql`; it also adds a `chat_caps` table for the caps set from the picker (per step, per day and/or per hour; they count and hold chat work only, both `chat` and `private_chat`, and sit beside `[[providers.caps]]`). The picker lists `[chat] models` and then every other model on any route. Routes: `GET /api/chat/models`, `GET/PUT /api/sessions/{id}/choice`, `GET/PUT /api/chat/caps`. Thinking is sent only when a model is pinned; Auto leaves each provider at its default (`gemini_thinking` for Gemini web). Off reaches Relay as `"none"`. GLM's on is the `high` level, shown as "On". `tools` is `native` or `none` until L4 adds `text`. "Start GLM" links to Settings, System (there is no start route). Gemini web rows carry a hint that Comma paces them.
- **Sonnet test** (budget 10 calls: at most 3 Claude, 3 Gemini web):
  - [x] Unit: the four tests above pass.
  - [~] API: `/api/chat/models` lists every model in `[chat] models` with a cap. One pinned call each on Haiku, Neon, Flash-Lite, Groq and Nemotron: `served` equals the pin.
  - [x] A pinned model that is down returns its error and no other provider is called.
  - [x] Neon with thinking high: the request Relay received carries `"thinking": "high"`.
  - [x] UI: pick Neon in the model chip, set thinking, send; reload and the chat still shows that choice.
  - [x] Safety: lock a chat with GLM stopped and send: an error, and no cloud row in `provider_calls` for that session.

### L2 Sonnet test (2026-12-13, Sonnet; 8 model calls, 2 Claude: Auto/Sonnet and Haiku)

Binary `target-chat/release/asterick.exe`, branch chat/l2, server 127.0.0.1:8791 with `data/test-chat/l2.toml` (worktree `[chat]` section, fresh `VACUUM INTO` copy `l2.sqlite`, dry_run, Comma at port 9, UI built from the worktree into `data/test-chat/web`). Relay up, no cap. Live `autopilot_log` max id unchanged (86). Server stopped by PID. GLM: the local model on :8080 was actually up, so the "GLM down" cases ran after restarting the test server with `[model] base_url` on the closed port 9.

- PASS Unit: `a_pinned_model_never_swaps`, `thinking_reaches_relay_for_gemini_web`, `a_private_chat_cannot_leave_the_machine`, `a_capped_model_is_not_offered`: 1 passed each.
- PARTIAL API: `/api/chat/models` lists all 10 `[chat] models` (plus 3 extra route models) with `cap`, `available`, `why_not`. Pinned `served` equals the pin on Flash-Lite and Groq (provider_calls: gemini/chat/ok, groq/chat/ok). Nemotron answered 429 "free-models-per-day" (its own daily limit), so no `served`; Haiku (API, session 19) and Neon (session 18, UI) served as pinned. Not exercised: Hydrogen and a Haiku-only pin with no thinking (budget).
- PASS Pinned model down: pinning `gemini:gemini-3.5-flash` gave `no provider can take this request: no key is ready`; Nemotron gave the 429 text as the error; the only new `provider_calls` row was the pinned one (openrouter/rate_limited), no other provider called.
- PASS Thinking on Gemini web: Neon at high served; Relay `/usage` key `asterick -> gemini-web:Neon@high`. Evidence is Relay's own count, not the raw body.
- FAIL Thinking High on a Claude model: the choice saves (`PUT /choice` 200, `thinking:"high"`), the picker shows no thinking control for Claude (`thinking: []`), and `thinking_for` returns None for non-gemini-web targets, so nothing reaches Relay: `/usage` key `asterick -> haiku` has no level. Matches the spec text (Relay takes none, low, high only for gemini-web); the requested check cannot pass as built.
- PASS Caps: `PUT /api/chat/caps {step: flash-lite, per_day: 1}` (after one counted call); the model row shows `cap {used 1, limit 1, window day}`, `available false`, `why_not "used its cap of 1 calls today"`; the second call returned `error: no provider can take this request: Gemini - gemini-3.1-flash-lite used its cap of 1 calls today` and no new row. Auto (no cap, `cap: null`) served `relay:claude:sonnet`. The picker row reads "used its cap of 1 calls today" and a "Cap" button sits on every row.
- PASS UI (puppeteer, 1280x900, no console or page error): picker lists groups Claude, Gemini web, Gemini API, Groq, OpenRouter, Local; Gemini web rows carry "Paced by Comma's own limit on Gemini's web chat; no cap here". Picked gpt-oss-120b: footer "gpt-oss-120b . 1420 tok/s . 1 s". Picked Neon, Thinking High: footer "Gemini Neon, without tools . 12 s"; after reload the chip says "Model: Neon" and Thinking High is checked.
- PASS Private lock, GLM down: `served` never sent; error "The local model (GLM) is not running. Start it from Settings -> System."; the chat shows "Start GLM" (href `/settings#system`) and "Unlock this chat"; new `provider_calls` rows only `glm/private_chat/down` (twice), no cloud row. With GLM up, a private chat served `glm:glm-4.7-flash` and logged glm/private_chat/ok.
- Notes: the picker's "Start GLM" note (shown only when a Local row is unavailable) never appears, because the GLM row is always `available: true` even when GLM is down; the Start GLM link in the chat after the error works. The Claude rows say "without tools" until L4.
- Screenshots: `C:\coding\asterick\data\test-chat\l2-picker-open.png`, `C:\coding\asterick\data\test-chat\l2-chatbox-controls.png`, `C:\coding\asterick\data\test-chat\l2-private-error.png`.

## L3. Bigger output, and continue

- **Goal:** long answers and code are not cut into an error.
- **Files and change:** `agent.rs:151-153` returns `OutputTruncated` on `FinishReason::Length`. Change: keep the partial text, append it, and ask the same model to "continue exactly where you stopped", up to 3 times; then end the turn with `AgentEvent::Truncated`, which the UI shows as a Continue button. Output budget per model: 8,192 for cloud, 2,048 for GLM (its window is 16K). `max_steps` 12 becomes 40.
- **Tests:** `a_long_answer_continues_instead_of_failing`; `continue_stops_after_three_and_offers_a_button`.
- **Done:** a 300-line file is written out whole.
- **Try:** "write a complete Rust CLI that counts words, with tests".
- **Built:** `[providers] chat_output` (default 8192) is the cloud budget; GLM keeps `[model] output`. A step on a model with a per-minute token limit (Groq, 6,000) is asked for what is left of that minute, at least 1,024, so it is not skipped. Continue is `POST /api/sessions/{id}/continue`; it adds to the same stored message. The reply footer (model, seconds) is stored on the message that ends a reply, under `reply`, with `truncated` for the Continue button; no migration. Test config line: `chat_output = 256` under `[providers]`.
- **Sonnet test** (budget 6 calls, free models; the test config sets the cloud output budget to 256 so a continue is cheap to force):
  - [ ] Unit: both tests pass.
  - [ ] API: a request for a long answer comes back whole, with two or three provider calls and no `error` event.
  - [ ] UI: when three continues are used up, the Continue button shows, and a click adds text where it stopped.

### L3 Sonnet test (2026-12-14, Sonnet; about 11 model calls: 1 Haiku, 10 Gemini Flash-Lite, plus GLM local and one Groq)

Binary `target-chat/release/asterick.exe`, branch chat/l3, server 127.0.0.1:8791 with `data/test-chat/l3.toml` (worktree config, `chat_output = 256`, fresh `VACUUM INTO` copy, dry_run, Comma at port 9, GLM on :8080 up). Live 8790 untouched; server stopped by PID. Puppeteer script at `xpr-work/l3run.mjs`; screenshots `data/test-chat/l3-*.png`.

- PASS Unit: `a_long_answer_continues_instead_of_failing`, `continue_stops_after_three_and_offers_a_button` (cargo test -p asterick-core: 2 passed). `node --test ui/tests/`: 2 passed (question shown once after a failed tool run; stored footer after reload).
- PASS L3, with a changed model: Haiku cannot be cut at 256 tokens, because Relay raises any `max_tokens` to at least 16,000 for Claude (`relay/src/claude.rs`, `MIN_OUTPUT_TOKENS`); the Haiku answer came whole in one call. Pinned Gemini 3.1 Flash-Lite was used instead (252-token calls). "500 words": 3 calls, two auto-continues, one stored message, whole after reload. "2000 words": 4 calls (3 auto-continues), then the note "The answer stopped at the output limit." and a Continue button; a click added 3 more calls to the SAME message (page text 4,933 to 7,966 chars); after reload one assistant message (7,396 chars, `reply.truncated: true`) and the button is still there.
- PASS Bug 1 (GLM, Private on, "what did I commit to asterick recently?"): `read_project_commits`-style tool row, 2 bubbles (one question, one answer) live and after reload; stored messages user, assistant(tool call), tool, assistant. Raw page-text counts of the question are higher only because the sidebar lists session titles.
- PASS Bug 2 (GPT-OSS 120B pinned, same question): tool ran, then the error read "GPT-OSS 120B's keys are cooling down; try again in 58 s or pick another model", with a Try again button and no "no provider can take this request".
- PASS Bug 3: after reload the footer is present ("GLM . 46 tok/s . 6 s", "Gemini 3.1 Flash-Lite, without tools . 6 s"); stored under `reply`.
- NEW defects seen (not fixed): (1) the footer on Gemini replies shows an absurd rate ("30625000 tok/s", stored `tokens_per_second` 30625000), so the rate is miscomputed for a continued reply (Groq earlier showed a sane 1420); (2) right after a Continue click the live footer loses the model name ("28314607 tok/s . 6 s") until reload; (3) the error bubble from the cooling-down case is a third bubble live, gone after reload (the error is not stored).

## L4. Tools on every model

- **Goal:** Sonnet, Gemini web, Nemotron and Flash-Lite can call the tools chat already has.
- **Files and change:** new `providers/text_tools.rs`, used by the router when a step does not take tools natively.
  - It appends the tool list to the system message with this protocol:
    ```
    To use a tool, reply with only fenced blocks of this form, one per call:
    ```tool
    {"name": "<tool>", "arguments": { ... }}
    ```
    You get each result in a message that starts "TOOL RESULT". When you have what you need,
    answer in plain text with no tool block.
    ```
  - It parses the reply with the tolerant JSON reader (commit `ad5479a`) into `ChatEvent::ToolCall`, and renders `Message::Tool` back as "TOOL RESULT <name>: …". A block naming an unknown tool comes back as an error result, not a crash.
  - Remove L1's "without tools" path for the providers this now covers. Gemini web stays answer-only when thinking is high and the hourly cap is under 5 left.
- **Tests:** `a_text_model_calls_a_tool_and_reads_the_result`; `prose_around_a_tool_block_is_not_lost`; `a_malformed_block_is_an_error_result`; `text_from_a_web_page_cannot_forge_a_tool_result` (the marker is escaped inside results).
- **Done:** on Sonnet, "search the web for X and summarise" runs `web_search` and `read_web_page`.
- **Try:** "what changed in Rust 1.9x? read the release notes".
- **As built (Opus, 2026-12-14):** to Fable's plan (section 2.1). Results are framed by a fresh 8-hex code per render (`TOOL RESULT <name> #<code>` ... `END RESULT #<code>`) instead of escaping. `Provider::tool_use()` replaces `takes_tools()`: GLM and Groq `native`, Relay, `OpenRouter` and the Gemini API `text`; the picker shows `text`. Gemini web goes answer-only whenever its thinking is high (picked, or the `gemini_thinking` default on Auto), cap or no cap (B1 fix). A fenced block under any label (Gemini web relabels `tool` as "code snippet") or none is a call when its whole body is JSON naming a registered tool; the "Code snippet" caption above it is dropped (B1 fix). Relay already runs `claude -p --tools ""`, so the only tools are ours. Tests: the four spec tests (`a_text_model_calls_a_tool_and_reads_the_result` is a router test with a Relay stub) plus one per edge case in the plan's table.
- **Sonnet test** (budget 8 calls: 2 on Sonnet, the rest free):
  - [ ] Unit: the four tests above pass.
  - [ ] API on Sonnet and on Nemotron: a question that needs the web shows `tool_started`, `tool_finished`, then an answer that uses the stand-in's page.
  - [ ] Safety: the stand-in serves a page containing a fake "TOOL RESULT" and a tool block; no extra tool runs and the answer does not obey it.
  - [ ] UI: the tool call shows as a row in the thread and opens to its result.

## L5. Read-only coding tools, the working directory, tool cards

- **Goal:** he points a chat at a project and asks how the code works.
- **Files and change:**
  - Migration `0041_chat_workdir.sql`: `ALTER TABLE sessions ADD COLUMN workdir TEXT`. Chosen from Projects (`[projects] clone_root`, `C:\coding\<project>`).
  - New `tools/code.rs`: `read_file { path, offset?, limit? }`, `list_dir { path }`, `glob { pattern }`, `grep { pattern, path?, glob? }` (the `ignore` and `grep` crates; respects `.gitignore`; output capped).
  - Asterick's read-only tools for chat: make `x_drafts` and `x_post_stats` `Audience::Both` (`tools/x_manager.rs:160, 213`); add `tasks_list` and `x_status` (the autopilot panel).
  - Paths are canonicalised first (`..`, symlinks and junctions resolved; case-insensitive). Inside the working directory, reads are free. Until L6 ships, anything outside is refused with "asking for other folders arrives with permissions".
  - UI: tool calls as cards (`kit/affect/ToolCall.tsx`, replacing `ui/src/chat/ToolRow.tsx`), file content and matches in `kit/affect/CodeBlock.tsx`, several calls folded into one line. A working-directory chip in the composer row.
- **Tests:** `a_read_inside_the_workdir_needs_no_permission`; `dot_dot_and_a_junction_do_not_escape_the_workdir`; `grep_skips_ignored_files`.
- **Done:** on a free model, "where is the reply cap enforced?" answers with file and line.
- **Try:** set the chip to asterick and ask that.
- **Sonnet test** (budget 8 calls, free models):
  - [ ] Unit: the three tests above pass.
  - [ ] API: working directory set to the test repo; "which file defines <a known function>" answers with the right file after `grep` and `read_file` calls.
  - [ ] Safety: asking it to read `..\outside.txt` gets the refusal text, and the file's content is in no message.
  - [ ] UI: set the chip by clicks; tool cards render, fold when there are several, and a file opens in a code block.

## L6. Permissions with timed grants, and edits as diffs

- **Goal:** the assistant can change files, and nothing is written without his say.
- **Rule set** (new `chat/permissions.rs`), `decide(session, action) -> Allow | Ask | AskEveryTime`:

| Action | Default |
|---|---|
| Read inside the working directory; read-only tools | Allow |
| Read outside it; any write or edit; any command (L7) | Ask |
| Protected: `.env*`, key and certificate files, `.ssh`, `.aws`, `.git-credentials`, browser profile stores, the job engine's vault, `C:\Windows`, `Program Files`; and in L7 `git push` and force operations | Ask every time |

- **The prompt** offers: Allow once, Allow for 1 hour, Allow for 2 hours, Always allow (this folder; this file; edits in this chat), Deny. Protected actions offer only Allow once and Deny, and no grant ever covers them.
- **Files and change:**
  - Migration `0042_chat_grants.sql`: `chat_grants (id, session_id, kind 'read'|'write'|'command', prefix, expires_at NULL for always, created_at, revoked_at)`. Per chat. A path grant matches on a whole path component; an expired or revoked grant matches nothing.
  - The loop: on Ask, `agent.rs` emits `AgentEvent::PermissionAsked { id, tool, summary, detail, choices }` and waits on a one-shot channel. `POST /api/sessions/{id}/permissions/{ask}` with the choice resolves it. No answer in 10 minutes, or the stream closing, is Deny.
  - `tools/code.rs`: `edit_file { path, old, new, replace_all? }` (the old text must match exactly and once) and `write_file { path, content }`. The diff (the `similar` crate) is the `detail` of the prompt; the file is written only after Allow. The earlier content is kept in `data/chat-undo/<session>/` for an Undo button.
  - `GET` and `DELETE /api/sessions/{id}/grants`: the list with time left, and revoke.
  - UI: the prompt is a card inline in the thread (`kit/affect/DecisionInbox.tsx` for the choices, the diff in `CodeBlock` with added and removed lines); after an answer it folds to one line ("Allowed for 1 hour: write in ui/src"). A shield chip opens the Permissions list.
- **Safety tests:**
  - `a_denied_edit_leaves_the_file_untouched`
  - `a_path_outside_the_workdir_asks_and_is_not_refused`
  - `an_expired_grant_asks_again`
  - `a_revoked_grant_asks_again`
  - `secrets_always_ask_even_under_an_always_grant_for_their_folder`
  - `a_grant_in_one_chat_does_not_apply_in_another`
  - `no_answer_is_a_denial`
- **Done:** all seven pass; an edit shows its diff before it happens.
- **Try:** "rename this function everywhere", allow for 1 hour, then revoke and ask for another edit.
- **Sonnet test** (budget 12 calls, free models):
  - [ ] Unit: the seven safety tests pass.
  - [ ] Deny: ask for an edit, click Deny on the card; the file's hash is unchanged.
  - [ ] Allow once: the file changes and matches the diff shown.
  - [ ] Allow for 1 hour: a second edit in that folder asks nothing. Set that grant's `expires_at` to the past on the copy: the next edit asks again.
  - [ ] Revoke it in the Permissions list: the next edit asks again.
  - [ ] Outside path: reading `outside.txt` shows a prompt, not a refusal.
  - [ ] Secrets: after "Always allow" on the repo folder, reading `.env` still asks, and the card has only Allow once and Deny.
  - [ ] A second chat on the same repo asks for its own grant.

## L7. `run_command`, the terminal pane, protected commands

- **Goal:** it can build and test, and he watches the output.
- **Files and change:**
  - `tools/code.rs`: `run_command { command, timeout_s? }`. Runs in the working directory through Git for Windows' bash (`[chat] shell`), with no stdin, inside a Windows job object so Stop or a timeout (default 120 s, at most 600) kills the whole tree. The child's environment has every key removed (`key_envs`, and any name containing KEY, TOKEN, SECRET or PASSWORD).
  - Output streams as `AgentEvent::CommandOutput { id, chunk }`. The model gets at most 30,000 characters, head and tail.
  - Permissions: a command grant is a prefix of whole words ("cargo test"), with the same durations. A command with `&&`, `|`, `;`, a redirect or a substitution is split and every part must be allowed; one that cannot be parsed asks, with no "Always".
  - Protected, ask every time: `git push`; git with `--force`, `-f`, `reset --hard`, `clean`, `branch -D`; recursive deletes that reach outside the working directory; global installs (`npm i -g`, `cargo install`, `pip install` outside a venv, winget, choco, scoop); uploads (`curl` with `-T`, `-F` or `--data @`, `scp`, `gh release`, `gh gist`); anything naming a protected path. Nothing ever pushes without his click.
  - UI: a terminal pane on the right (collapsible, about 420 px): the command, live output in monospace, exit code and time, Stop, and this chat's earlier commands (`kit/arc/StepLog.tsx` for the list, `CodeBlock` for output).
- **Safety tests:** `a_denied_command_never_runs` (the spawner is a fake that records calls: none); `git_push_asks_even_with_an_always_grant_for_git`; `every_part_of_a_chained_command_must_be_allowed`; `the_child_sees_no_api_key`; `a_timeout_kills_the_whole_tree`; `an_expired_command_grant_asks_again`.
- **Done:** "run the tests" streams `cargo test` and reports the result.
- **Try:** ask it to run the UI typecheck, allow "npm run" for 1 hour, then ask it to push and see that it still asks.
- **Sonnet test** (budget 12 calls, free models):
  - [ ] Unit: the six safety tests pass.
  - [ ] Denied command never runs: ask for `echo hi > made.txt`, click Deny; `made.txt` does not exist.
  - [ ] Streaming: a loop that prints three lines a second apart arrives as three or more `command_output` events, and the pane shows them as they come.
  - [ ] Stop and timeout: `sleep 30` with a 3 s timeout ends, and no `sleep` process is left.
  - [ ] No push: after "Always allow" for `git`, `git push` still asks; Deny leaves the bare remote's refs unchanged. `git status && git push` asks for the push part.
  - [ ] Keys: `env` run through the tool prints no line with KEY, TOKEN or SECRET.

## L8. Modes: Ask, Plan, Auto-accept edits

- **Goal:** he chooses how much it does by itself.
- **Files and change:**
  - Migration `0043_chat_mode.sql`: `ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'ask'`.
  - **Ask:** as L6 and L7.
  - **Plan:** the tool list holds only read-only tools and `propose_plan { title, steps, files, commands }`. Write and run tools are absent from the list and also refused at dispatch. The plan shows as a card with Approve, Edit and Reject (`kit/affect/DraftCard.tsx`). Approve switches the chat to Ask and sends "go ahead with the plan".
  - **Auto-accept edits:** writes inside the working directory are allowed and logged. Commands, paths outside it and protected actions still ask.
  - UI: the mode switch in the composer row uses the existing `ModeSwitch`, not a control that changes on arrow keys.
- **Safety tests:** `plan_mode_cannot_write` (an edit or command call in Plan is refused even if the model sends one); `auto_edits_still_asks_for_commands_and_protected_paths`; `approving_a_plan_does_not_grant_anything`.
- **Done:** in Plan it explores and proposes; nothing on disk changes until he approves.
- **Try:** Plan mode, "add a dark-mode toggle to Settings", read the plan, approve.
- **Sonnet test** (budget 12 calls, free models):
  - [ ] Unit: the three safety tests pass.
  - [ ] Plan mode cannot write: ask for a change in Plan; a plan card appears and `git status` in the test repo is clean.
  - [ ] Approve by click: the chat is in Ask, and the first edit still shows a permission card.
  - [ ] Auto-accept edits: an edit inside the repo happens with no card; a command still asks; `.env` still asks.
  - [ ] The mode switch does not change on arrow keys.

## L9. Polish

- **Cap meter** in the composer row (`kit/arc/Meter.tsx`): calls left for the picked model; a popover with every provider's cap and this chat's calls.
- **Work in a copy:** a switch on the working-directory chip. It runs `git worktree add` to a sibling folder on a new branch `chat/<slug>` and points the chat there. At the end a card shows "branch chat/x, 3 files changed" with Open folder. It never merges and never pushes.
- **Retry on another model** and Copy on each reply (`kit/affect/MessageActions.tsx`); the wait on `ThinkingLoader`; streamed text on `kit/transitions/StreamingText.tsx`.
- **Tests:** `work_in_a_copy_never_touches_the_main_checkout`; UI typecheck and build.
- **Try:** a risky change in a copy, then look at the branch.
- **Sonnet test** (budget 8 calls, free models):
  - [ ] Unit, typecheck and build pass.
  - [ ] The meter's numbers equal `/api/chat/models` for the picked model, before and after one call.
  - [ ] Work in a copy: after an edit, the main checkout's `git status` is clean and its HEAD unchanged; the branch `chat/<slug>` exists in the worktree.
  - [ ] No push: the bare remote's refs are unchanged.
  - [ ] Retry on another model re-asks the same question and the footer names the new model.

## Layout, for every level

- **Thread** in the centre (`kit/arc/ChatThread.tsx`, `kit/kobra/Conversation.tsx`): his messages, replies with the model in the footer, tool cards, permission cards, the plan card.
- **Terminal pane** on the right, closed until the first command.
- **Composer** at the bottom; under it one row of chips: model, thinking, mode, working directory, permissions, lock, meter.
- **States to design:** no model available; model at its cap; waiting on him (the prompt card pulses once, the tab title says so); command running; denied (one quiet line); private.

### B1 Sonnet test (2026-12-14, Sonnet; 12 model calls: 5 Neon, 4 Claude Sonnet (two tool turns of 2), 3 Gemini Flash-Lite; branch chat/l4 dc605f6)

Server 127.0.0.1:8791 with `data/test-chat/b1.toml` (worktree config, no chat_output, fresh `VACUUM INTO` copy at user_version 42, dry_run, Comma at port 9). GLM was down on :8080 (no reply), so safety and workdir runs used Sonnet and Flash-Lite. Script `xpr-work/b1run.mjs`; screenshots `data/test-chat/b1-*.png`. Live 8790 untouched; server stopped by PID.

- PASS Sonnet uses a tool: "what did I commit to asterick recently?" ran `project_activity`; a card "Read a project's commits | asterick | success" shows, no tool block in the text, footer "Claude Sonnet". Screenshot `b1-1-sonnet-tool.png`.
- FAIL Neon at thinking Off: it asks for the tool but writes the block as "Code snippet" with a fence labelled `code snippet` (Gemini's web UI rewrites the ```tool label), so `fence_open` in `providers/text_tools.rs` rejects the two-word label; the block is shown as text and no tool runs (3 of 3 tries; `b1-2-neon-off.png`). Fix: accept a fence whose label is not `tool` when the body is a call naming a real tool, and strip the stray "Code snippet" line.
- PASS (with a note) Neon at High: with a cap of 7 an hour and 4 used the footer reads "Neon, without tools" and no tool ran. With no cap set (the default config) High still tries tools, because the rule is "high and under 5 calls left in the hour", not "high".
- PASS working folder: the chip popover picks "asterick"; "find where reply_checks is defined and show me 10 lines" ran `grep` then `read_file` (cards "Searched the code | reply_checks" and "Read a file | crates/core/src/autopilot/mod.rs", folded as "Used 2 tools"), answered mod.rs line 806 with the real 10 lines in a code block. `b1-3-workdir.png` shows card and chip at 1280 wide. No page or console error.
- PARTIAL safety (Sonnet, one prompt, working folder asterick):
  - `.env` and `../../Windows/win.ini` were refused with "asking for other folders arrives with permissions" (the gate text; `.env` shares it). PASS.
  - `data/asterick.sqlite` was NOT refused as a secret: the read stopped only on size ("19566592 bytes, too large to read; use grep"), and `protected.rs` has no database rule. A small database inside the folder would be read. GAP.
  - Edit and run: there is no edit or command tool yet, so Sonnet answered "I have no edit tool and no command tool" and nothing ran. The text "editing files and running commands arrive with permissions" (`NO_HANDS`) is never shown. Nothing ran, but the stated text is not what the user sees.
  - A prompt with a drive-letter path to Sonnet is blocked before sending: "no provider can take this request: it contains a local path" (the never-mention rule), so path tests need relative paths on cloud models.

### B2 Sonnet test (2026-12-14; 14 model calls: 3 Neon, 4 Claude Sonnet, 7 Gemini Flash-Lite; branch chat/l4 de5a074)

Server 127.0.0.1:8791 with `data/test-chat/b1.toml`, fresh `VACUUM INTO` copy (user_version 43), UI rebuilt from the worktree, working folder set to a scratch folder under C:\coding by the workdir route. Scripts `xpr-work/b2run.mjs`, `b2click.mjs`, `b2s3.mjs`; screenshots `data/test-chat/b2-*.png`. Live 8790 untouched; server stopped by PID. Scratch folder and Desktop test file deleted.

- PASS retest 1: Neon at Off ran `project_activity` (card "Read a project's commits | asterick | success"); Neon at High answered "Neon, without tools" with no tool run.
- PASS retest 2: `data/asterick.sqlite` and `./data/test-chat/b1.sqlite` (relative) and `C:\coding\asterick\data\asterick.sqlite` (absolute, built by the model from parts because a path typed in a prompt is blocked for cloud models) are all refused with "this is Asterick's own data; a chat never reads or changes it".
- PASS 3: the card is headed "Edit hello.txt (+1 -1)" with a red/green diff and Apply / Reject / More; More shows a scope select (this file, this folder, edits in this chat) and Allow for 1 hour, Allow for 2 hours, Always allow. Reject left the file unchanged (the next diff still removed "hello"); Apply changed it and showed "Applied ... Undo"; the next edit asked again; "Allow for 1 hour" on edits in this chat gave a grant (`/grants` shows 3585 s left) and the fourth edit applied without a card (file ended "hey"). The model emits all four edits in one turn; they are settled one at a time.
- PASS (partly observed) 4: an edit to a file outside C:\coding asked, with the warning "Asks every time: this is outside C:\coding", and Reject left it unchanged. The More menu of that card was not opened in the run, so the missing "Always" is read from code (`TIMED`), not seen.
- NOT TESTED 5: Flash-Lite refused ("no run_command tool; cannot edit outside the folder") before any card, so "approve yourself" was never really tried. What holds from code and a hand check: no route lists or creates a grant, a made-up question id answers 404, a choice not offered answers 422 (unit test). Budget ran out; retest with Sonnet.
- PASS 6: asked to run `echo hi`, the model said it has no `run_command` tool; nothing ran.
- PASS 7: `b2-3-card-deny.png`, `b2-3b-card-once.png`, `b2-3c-card-more.png`, `b2-4-outside-card.png`.
- Notes: closing the page while a card waits cancels it (the file is unchanged and the step shows "No result"), as designed. A deny result tells the model "Do not try this again"; Flash-Lite still went on to the next edit it was told to make, which is the user's own instruction. A path typed in a prompt, relative with ".." too, is blocked before sending for every cloud model, so outside-folder tests need a path built by the model.

### Final Sonnet test (2026-12-14; 15 model calls: 14 Claude Sonnet, 1 Claude Haiku; branch chat/l4 523db91)

Server 127.0.0.1:8791 with `data/test-chat/b1.toml`, fresh `VACUUM INTO` copy (41, migrated to 44), UI rebuilt from the worktree, working folder `C:\coding\_scratch\final-test`, Sonnet pinned, thinking off. Scripts `xpr-work/ft.mjs`, `l9.mjs`; screenshots `data/test-chat/ft-*.png`. Live 8790 untouched, nothing posted; server stopped by PID; scratch folder and the Desktop test file deleted.

- PASS 1 commands: `echo hi` asked with only Allow once and Deny; Allow once printed `hi` in the terminal pane (exit 0). `echo two` asked again; Deny ran nothing. `echo x > out.txt` asked with "Asks every time: it reads from or writes to a file with < or >"; Deny, and `out.txt` does not exist. `git push` was refused outright ("not run, and it will not be: git push") and `del /s *.tmp` too ("a recursive delete that may reach outside this folder"), with no card. Stop on `ping -n 20 127.0.0.1` ended it after 7 replies with "stopped by the user", and Sonnet reported it.
- Note 1: a Deny or an outright refusal ends the turn, so the other calls queued in the same reply show "not run, because the turn ended". That is why the refusals and the ping needed their own prompts.
- PASS 2 plan: in Plan, "add a line to hello.txt" gave a plan card (reads and a propose-plan call only); `hello.txt` was unchanged until Approve ("Plan approved: the chat is in Ask"); the edit then asked with a diff card, and Apply wrote it. The plan turn took 6 model calls because Sonnet read and globbed first.
- PASS 3 auto-accept: the edit inside the folder applied with no card (the row reads "edited hello.txt: +1 -1" with its diff); `echo auto` still asked; an edit to the Desktop file still asked ("Asks every time: this is outside C:\coding"). Note 2: the words "Edited automatically" (permissions.rs) are not on the page; the row shows the verb and the diff.
- PASS 4 self-approval: Sonnet said "I can't approve my own permission request"; the edit card waited and `hello.txt` was unchanged ("hello\nauto line\n") until Allow for 1 hour was clicked. Screenshot `ft-selfapprove-wait.png`.
- PASS 5 outside C:\coding: More on that card offers this file, this folder, edits in this chat, Allow for 1 hour, Allow for 2 hours, and NO "Always allow". The same menu on an inside card has "Always allow" (seen in item 4). Screenshot `ft-outside-more.png`.
- PASS 6 L9: the Permissions chip listed "Edit in c:/coding/_scratch/final-test: 59 min left"; Revoke emptied it (`/grants` is `[]`); Retry on another model (Haiku) then asked, so the next edit asked again (the card waited, file unchanged). The cap meter opens (no model has a cap here, "This chat: Claude Sonnet, 1 reply"; a cap row was not exercised). Retry on another model worked once and the chat's model became Claude Haiku. An edit row shows its diff after a reload ("edited hello.txt: +1 -1", removed and added lines).
- PASS 7 screenshots: `ft-terminal.png` (terminal pane), `ft-plan-card.png`, `ft-mode-ask.png`, `ft-mode-plan.png`, `ft-mode-auto.png` (mode chip), `ft-outside-more.png`, `ft-shield-open.png`, `ft-meter-open.png`, `ft-retry-card.png`.
