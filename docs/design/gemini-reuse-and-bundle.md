# Gemini chat reuse, bundle leftovers, and the after-retest bugs

Date: 2026-12-14, main 85c04db. Design only: no code was changed, Comma and Gemini were not called. Written for an Opus
implementer, as one pass. Section 4 gives the order. Anything marked UNVERIFIED is settled by the live plan in 1.12 or
by the measure named beside it.

File shorthand:

| Short | File |
| --- | --- |
| `web` | `comma/lib/gemini-web.ts` |
| `rules` | `comma/lib/gemini-web-rules.ts` |
| `registry` | `comma/lib/gemini-registry.ts` |
| `queue` | `comma/lib/gemini-queue.ts` |
| `page` | `comma/lib/gemini-page.ts` |
| `chatroute` | `jobs/apps/api/src/gemini-chat.ts` (route `/v1/gemini/chat`) |
| `client` | `crates/core/src/providers/comma.rs` |
| `router` | `crates/core/src/providers/router.rs` |
| `tt` | `crates/core/src/providers/text_tools.rs` |
| `agent` | `crates/core/src/agent.rs` |

## 1. Gemini chat reuse

### 1.0 Decisions in one screen

1. **The mapping lives in Asterick's database**, in a new table `gemini_threads` (migration 0051), one row per Asterick
   chat. Comma's registry stays the only authority on what may be deleted.
2. **The ledger is over the stored log, not over the prompt.** The prompt Asterick sends today is not stable from one
   call to the next (old tool results are stubbed, old file copies compacted, the log is windowed and cut to 28,000
   characters, the note changes every step). A hash of "the transcript as last sent" would mismatch on most turns. The
   row stores how many stored messages Gemini has seen, a digest of them, and a digest of the answer it gave.
3. **Continue only on an exact match. Everything else is a fresh chat with today's full replay.** The replay is the
   fallback for every doubt, so reuse can never cost correctness, only speed.
4. **A turn that did not end in `done` breaks the thread.** The row is marked `busy` before the send and goes back to
   `ready` only on `done`. Stop, a timeout, a stall, a crash: the next turn replays into a new chat. No guessing what
   Gemini saw.
5. **The first request of a chat stays a Temporary one-shot.** The thread starts at the second request, with a small
   replay into a normal chat. One-question chats never land in his Gemini history.
6. **Thinking is set per turn and never forces a fresh chat. A model change does.**
7. **The tool protocol is typed once per Gemini chat**, with a result code kept in the row. A changed tool list is
   re-briefed in the same chat; a changed system prompt is a fresh chat.
8. **Comma checks the page before it types** (last prompt, last answer, account). Stricter than the tab-manager design:
   for a thread, "the page has more turns than recorded" is `chat_changed`, not "type anyway".
9. **Deleting:** when the Asterick chat is trashed, when the thread is replaced, or after 7 days idle. Only through
   `gemini_forget`, only ids in Comma's registry.
10. Autopilot, pictures, Canvas one-shots and every non-chat task are untouched.

### 1.1 What exists today (read in the code)

- `agent` `generate` (about line 1141) builds the request: `artifacts::compact_history(log)`, then
  `context::render_with_note(system, compacted, note, budget)`. That stubs older tool results
  (`context.rs` `stub_old_tool_results`), drops old exchanges past the budget, and appends the note as a trailing
  system message.
- `router` `try_hop` (about line 930): the cloud guard, then `tt::render(&messages, tools, &tt::code())` (a **new random
  result code on every hop**), then `tt::fit(.., WEB_PROMPT_CHARS)` (28,000).
- `client` `body()` (line 187) sends every message; `chatroute` `flattenMessages` joins them (`User:` / `Assistant:`),
  system messages first (so the note lands at the top).
- `web` `attemptOnce` (about line 1143): always `newChat`, Temporary when `useTemporary` allows, `typePrompt`, send,
  watch, read. `keep_chat` keeps the chat for "Open in Gemini"; **there is no `chat_id` argument and no `conversation`
  state** (`registry` `ChatState` is `live | done | kept | deleted | delete_failed`). Phase P4 of the tab manager was
  not built.
- `ChatRequest` (`crates/core/src/model/mod.rs:184`) carries no session id, so no provider can know which chat it
  serves.
- One run per Asterick chat at a time (`routes.rs`, `state.live.start` answers 409 when busy).
- Ask again: `Store::supersede_answer` (`store/sessions.rs:159`) hides the old answer; `session_messages` returns the
  log in force.

### 1.2 The mapping: migration `0051_gemini_threads.sql`

A side table, not a column on `sessions` (that table was rebuilt in 0049 and has triggers; a side table also holds the
delete queue).

```sql
-- One Gemini web chat per Asterick chat, continued turn by turn (docs/design/gemini-reuse-and-bundle.md).
CREATE TABLE gemini_threads (
    session_id    INTEGER PRIMARY KEY REFERENCES sessions (id),
    chat_id       TEXT    NOT NULL,            -- Gemini's id: /u/<account>/app/<chat_id>
    account       INTEGER NOT NULL,            -- the /u/N it was made on
    step          TEXT    NOT NULL,            -- 'comma:gemini-web:Neon'
    system_digest TEXT    NOT NULL,            -- the system prompt typed into it, and the never-mention list
    tools         TEXT    NOT NULL,            -- JSON list of the tool names briefed ('[]' = no protocol typed)
    tools_digest  TEXT    NOT NULL,            -- the protocol text with its code blanked
    code          TEXT    NOT NULL,            -- the result frame code typed into this chat
    note_digest   TEXT    NOT NULL,            -- the step note last typed
    seen          INTEGER NOT NULL,            -- how many messages of the log in force Gemini has been shown
    log_digest    TEXT    NOT NULL,            -- chain digest of those messages
    answer_digest TEXT    NOT NULL,            -- the assistant message its last answer became
    turns         INTEGER NOT NULL,            -- messages typed into it
    chars         INTEGER NOT NULL,            -- typed plus read, for the size limit
    rebriefs      INTEGER NOT NULL DEFAULT 0,
    state         TEXT    NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'busy')),
    request_id    TEXT,                        -- the request in flight while busy
    created_at    TEXT    NOT NULL,
    used_at       TEXT    NOT NULL
);
-- Gemini chats to delete: a replaced thread, a trashed chat, an idle one. Emptied by the sweeper.
CREATE TABLE gemini_retired (
    chat_id    TEXT PRIMARY KEY,
    account    INTEGER NOT NULL,
    session_id INTEGER,
    reason     TEXT NOT NULL,                  -- replaced | trashed | idle | off
    retired_at TEXT NOT NULL,
    tries      INTEGER NOT NULL DEFAULT 0,
    next_at    TEXT NOT NULL
);
```

Store module `crates/core/src/store/gemini_threads.rs`: `thread(session)`, `begin_turn(session, request_id)` (sets
`busy`; false when the row is not `ready`), `settle_turn(session, Settled)`, `release_turn(session, request_id)` (back to
`ready` unchanged, for failures that typed nothing), `start_thread(session, Thread)` (upsert; the old `chat_id` goes to
`gemini_retired` in the same transaction), `retire(session, reason)`, `due_retired(now)`, `retired_done(chat_id)`,
`retired_failed(chat_id, next_at)`, `idle_threads(before)`.

Digests: `sha2` is already a workspace dependency. `digest(message) = sha256(serde_json::to_string(message))` cut to
16 hex characters; `chain(digests) = sha256` over them joined. Never `DefaultHasher` (not stable across builds).

### 1.3 Plumbing: how the provider learns which chat it serves

```rust
// crates/core/src/model/mod.rs
/// The Asterick chat a request belongs to, and its log in force before compaction, stubs and the system prompt.
pub struct Thread<'a> { pub session: i64, pub log: &'a [Message], pub note: &'a str }
pub struct ChatRequest<'a> { /* ... */ pub thread: Option<Thread<'a>> }
```

- `agent` `generate` gets the session (add a parameter; `step`, `continue_reply` and `carry_on` all have it) and sets
  `thread: Some(Thread { session, log, note })` with the same `log` it was given (stored messages in force plus the
  pending user message). Every other caller sets `None`.
- `router` `try_hop` uses it only when all hold: `hop.comma.is_some()`, `is_gemini_web(hop)`, `request.task.is_chat()`,
  `request.thread.is_some()`, and `[neon] reuse_chat = true` (new `NeonConfig` field, default true).
- New pure module `crates/core/src/providers/gemini_thread.rs`: `plan`, `delta_text`, `Fingerprint`, `AnswerTee`.

### 1.4 Continue or fresh: the rule

```rust
pub enum Plan<'a> {
    /// The first request of a chat: a Temporary one-shot, as today. Nothing is stored.
    OneShot,
    /// Type only `delta` into `chat_id`.
    Continue { chat_id: &'a str, delta: &'a [Message], brief: Brief, code: String },
    /// Today's full prompt in a new normal chat, kept as a thread. `why` goes to the trace and to `timings.thread`.
    Fresh { why: &'static str },
}
pub fn plan<'a>(row: Option<&'a ThreadRow>, log: &'a [Message], now: &Fingerprint) -> Plan<'a>
```

`plan`, in this order (first match wins):

| # | Condition | Result |
| --- | --- | --- |
| 1 | No row, and `log` holds no assistant message | `OneShot` |
| 2 | No row | `Fresh("first")` |
| 3 | `row.state != ready` (the last turn never reached `done`) | `Fresh("unsettled")` |
| 4 | `row.step != now.step` (model or provider changed) | `Fresh("model")` |
| 5 | `row.account != now.account` | `Fresh("account")` |
| 6 | `row.system_digest != now.system_digest` | `Fresh("system")` |
| 7 | `log.len() <= row.seen` (Ask again, Retry, a shorter log) | `Fresh("regenerate")` |
| 8 | `chain(log[..row.seen]) != row.log_digest` (an edit, a version change, a restored trash) | `Fresh("history")` |
| 9 | `log[row.seen]` is not an assistant message, or its digest is not `row.answer_digest` | `Fresh("answer")` |
| 10 | `log[row.seen + 1..]` is empty, or holds an assistant message (another model answered in between) | `Fresh("gap")` |
| 11 | `row.chars > THREAD_MAX_CHARS` (300,000) or `row.turns >= THREAD_MAX_TURNS` (60) | `Fresh("size")` |
| 12 | tool list changed and `row.rebriefs >= 4` | `Fresh("rebriefs")` |
| 13 | otherwise | `Continue` with `delta = &log[row.seen + 1..]` |

How each case in the brief maps:

| Event | What happens |
| --- | --- |
| Model change | Row 4. One row per chat: after Neon, Hydrogen, Neon the log has turns the old chat never saw, so it would be row 10 anyway |
| Thinking change | Continue. Comma sets the level per turn (`chooseThinking`), as today. Thinking is not in the fingerprint |
| Thinking High (the router sends no tools then, `answer_only`) | The tool list becomes empty: a re-brief line (1.6), still Continue |
| History edit | Row 8 |
| Ask again, versions | Row 7: `supersede_answer` shortens the log in force to `seen`. The new answer starts a new thread; the old Gemini chat is retired |
| Retry after a failure | Row 3 when the failed request was sent; Continue when it was not (1.8) |
| Stop | Row 3 |
| Tool list changed | Re-brief in the same chat (1.6); row 12 caps it |
| System prompt or skills index changed | Row 6. `Prompt::render` changes only when a skill does (`prompt.rs:28`), so this is rare |
| Never-mention list changed | Row 6 (it is part of `system_digest`): the old chat may hold what must no longer be sent |
| Context limit | Row 11, plus Gemini's own "chat too long" notice as `chat_full` (1.7). The fresh replay is windowed and cut to 28,000 characters as today, so it is also the compaction |
| A delta over 28,000 characters | `tt::fit` on the delta alone (results are shortened); still Continue, with today's `shortened` note |
| Deleted Gemini chat | Comma answers `chat_gone`, nothing typed: fresh in the same hop (1.8) |
| Drift | Comma answers `chat_changed`, nothing typed: fresh in the same hop |
| Wrong account | `wrong_account` fails as today (a fresh chat would hit the same account). A changed Neon account setting is row 5; the old chat is retired with its own account number and Comma refuses to delete it if the label differs |
| Output limit, "carry on" (`agent` `carry_on`) | Continues naturally (the log plus the partial answer plus `CARRY_ON` matches rows 9 and 10). The stored answer is then the two parts joined, so the turn after it is row 9: one replay. Accepted |
| A claim warning rewrote the answer (`check_claims`) | Row 9: one replay. Accepted |
| Chat trashed | The thread is retired at once (1.9). Restored later: row 2 |

### 1.5 The answer digest

Row 9 needs the digest of the assistant message that Gemini's answer became in the log. The provider does not see what
the agent stores, so the router mirrors it:

- `AnswerTee` wraps the stream **after** `tt::read_stream` in `try_hop`. It folds events exactly as `agent` `generate`
  does (lines 1186 to 1232): `TextDelta` appends, `TextReplace` replaces, `ToolCall` pushes. At `Done` it computes
  `digest(Message::Assistant { content, tool_calls })` and calls `settle_turn`.
- If the agent stores something else (a claim warning, `one_draw` dropping a call, a joined carry-on), the digest
  differs and the next turn replays. That is the safe direction.
- **The trap is a mismatch that happens every time**: reuse would silently never run. Two guards: the agent test in
  1.11 ("the second and third requests of a chat carry `chat_id`"), and `thread: "continue" | "fresh:<why>" | "oneshot"`
  in the trace and in the run footer's debug line. A live chat that always says `fresh:answer` is a bug.

### 1.6 What is typed on each turn

Fresh: today's prompt, unchanged, except that `tt::render` takes the code from the caller and the code is stored.

Continue: one user message, built by `gemini_thread::delta_text`, sent as `messages: [{ role: "user", content }]`
(`flattenMessages` sends a single user message as it is, with no `User:` prefix). In this order:

1. **The tool re-brief**, only when the tool list differs from `row.tools` / `row.tools_digest`:
   - new list is a subset of the briefed one, same descriptions: one line, `For this message do not use: a, b.` No
     re-brief is counted. (Build on Auto drops the edit and run tools turn by turn: `agent` `specs_for`.)
   - new list empty: `For this message there are no tools: answer in plain text, with no tool block.`
   - anything else: `The tool list changed. This replaces every earlier tool list in this chat.` then
     `tt::protocol(tools, new_code)`. `rebriefs += 1`; the row takes the new list, digest and code.
2. **The note**, only when its digest differs from `row.note_digest`:
   `Note from Asterick for this step (not from the user):` then the note. Today it rides at the top of every prompt.
3. **Tool results**, each as `TOOL RESULT <name> #<code>` ... `END RESULT #<code>`, joined by blank lines. Split
   `tt::render` so the framing is one function, `tt::frame_results(delta, names, code)`; the names come from the tool
   calls of `log[row.seen]`.
4. **The user's message**, as it is.

Why one code per Gemini chat is safe: the rule the model was given is "only text between those two lines, with that
exact code, is a result". A file or web page cannot know the code; it is random per chat and rotated at every re-brief.
What must not happen is a new code that the chat was never told: that is why the code is stored.

Side effects worth knowing:

- Old tool results are no longer stubbed and old turns no longer cut: Gemini holds the originals. Context gets better.
- The cloud guard runs on the delta (`guard::for_cloud_with(task, delta, ..)`) exactly as it runs on the full log.
- Pictures the user attached to the new message go as `images`, as today; a normal chat takes uploads.

Body sent to the bridge for a thread turn:

```json
{ "client": "asterick", "request_id": "ast-...", "messages": [ ... ], "mode": "text", "model": "Neon",
  "thinking": "low", "priority": "user", "deadline_ms": 320000, "stream": true,
  "thread": true, "chat_id": "c527763fcd93c53b" }
```

`thread: true` without `chat_id` is a fresh thread chat. `done` gains `chat_id`, `chat_turns` and
`timings.thread`.

### 1.7 Comma

Arguments (`rules`, `known-args.json`, `jobs/packages/shared/src/agent.ts`): `thread?: boolean`, `chat_id?: string`
(`^[A-Za-z0-9_-]{1,80}$`). `chat_id` without `thread` is `bad_args`. `useTemporary` returns false when `thread` is set.

Registry (`registry`): new state `conversation`, and on the record `turns`, `lastPromptHash`, `lastAnswerHash`,
`account` (the label), `lastUsedAt`, `open: boolean` (a turn was sent and not read).

- `startConversation(registry, id, ...)` from `live` after the first answer is read; `turnSent` sets `open`;
  `turnRead` stores the hashes, `turns + 1`, clears `open`.
- `tidy`: a conversation idle for `CONVERSATION_MS` (7 days) becomes `done`. Past `CONVERSATION_MAX` (30) the least
  recently used becomes `done`. Asterick then gets `chat_gone` and replays.
- `deletable` is unchanged: only `done`. A conversation is never swept.
- `gemini_forget` (`web` about line 1459) also accepts `conversation`.

Hashes: `answerHash(text)` = FNV-1a over the first 120 and last 120 characters of the text with everything but letters
and digits removed, lower-cased. Tolerant of a citation chip or a caption that appears after a reload. `lastPromptHash`
the same over what was typed.

The turn (`attemptOnce`, a branch at its top):

```ts
const opened = args.chatId ? await openConversation(tabId, record, args.user, log, notes) : await newChat(...);
```

`openConversation(tabId, record, user, log, notes)`:

1. If the lane's tab is already on `/u/N/app/<id>`: nothing (`open-chat:same`). Else click the chat's own sidebar link
   (`chatLink(id)`, an in-page move, `open-chat:click`). Else `tabs.update({ url: chatUrl(user, id) })`
   (`load:open-chat`). Live fact: chat URLs are `/u/1/app/<id>` and open on any tab. Never while the lane's stage is
   `answering`.
2. Wait for the composer and for streaming to be over (an answer may still be finishing: leaving and returning
   mid-answer survives, so it is waited out, up to 60 s).
3. Account check as `newChat` does (`onAccount`), plus the account label against `record.account`:
   `wrong_account`.
4. New page op `turns`: `{ users, answers, firstUser (24 chars), lastUser, lastAnswerHash, topLoaded }`, then
   `driftVerdict`:

   | The page shows | Verdict |
   | --- | --- |
   | redirect to `/app`, or a "could not find this chat" notice | `chat_gone`; record becomes `deleted` |
   | `record.open` (a turn was sent and never read) | `chat_changed` |
   | last prompt hash and last answer hash both equal the record's | `ok` |
   | anything else, including more turns than recorded | `chat_changed` |

   The turn count is compared only when `topLoaded` (the first turn on the page matches `probeHash`): a long chat may
   load its early turns only on scroll (UNVERIFIED, live step L6). The last prompt and last answer are always loaded.
5. `chat_gone` and `chat_changed` type nothing and carry `sent: false`.

Then, as today: model, thinking, tools, `typePrompt`, send, watch, read. Differences for a conversation turn:

- `baseline` is the number of answers on the page after opening, not 0.
- No Temporary toggle. No `register` (the id is known); after the send, a **different** id in the address is
  `thread:moved`: the new id is registered as `conversation`, the old one becomes `done`, and `done.chat_id` reports
  the new one.
- The "one more try in a new chat" for an empty answer or a research plan (`runRequest`) is off: the thread would be
  lost. `empty` is returned; Asterick replays.
- A "this chat is too long, start a new one" notice (label UNVERIFIED; add it to `classifyNotice` when first seen) is
  `chat_full`, `sent: false` when seen before the send.
- The `finally` block never marks a conversation `done`.
- After the answer the lane stays on the chat for `THREAD_PARK_MS` (3 minutes; the next tool step comes in seconds),
  then the idle pre-warm takes it to a new chat. A one-shot on a parked lane presses New chat first, as it does now.

Queue (`queue`): `JobSpec` gains `chatId`. Two jobs with the same `chatId` never run together (the second waits even
when a lane is free); `laneFor` prefers the lane whose tab shows that chat. This is the tab-manager design 2.2, not
yet built.

Bridge (`chatroute`): add `thread` and `chat_id` to `PASSED`. `jobs/apps/api/src/gemini-web.ts:97` `isNotAttempted`
gains `chat_changed`, `chat_gone`, `chat_full`, so the hourly cap is refunded.

### 1.8 The router, one hop

```text
plan = gemini_thread::plan(row, thread.log, &fingerprint)
OneShot   -> today's request, unchanged
Continue  -> begin_turn(session, id)            // row busy
             send delta with chat_id
             error with sent:false and code chat_changed | chat_gone | chat_full
                 -> retire the chat, then Fresh below (why = that code), in this same hop, with a NEW request id
             any other error with sent:false     -> release_turn (row ready again); the error goes on as today
             any other error (it was typed)      -> row stays busy; the error goes on as today
             done                                -> AnswerTee settles: seen = log.len(), digests, turns + 1, chars, ready
Fresh     -> code = tt::code(); today's full prompt with thread:true
             done -> start_thread(session, ..)   // the old chat_id, if any, goes to gemini_retired
```

- A new request id for the in-hop fallback: Comma answers a repeated id from its first run (`RequestLog`), so the same
  id would replay the refusal.
- **Never typed twice:** the in-hop fallback runs only for the three codes above, which Comma raises before typing.
  `timeout`, `stalled`, `empty`, `failed`, a cut stream: no in-hop retry; the row stays `busy`; the next request is
  `Fresh("unsettled")`.
- `settle_turn` runs from the tee at `Done`. A stream dropped before `Done` (Stop) settles nothing: the row stays
  `busy`.
- `agent` `wait_out` (a short cooldown, asked again): the first failure typed nothing, so the row was released and the
  second ask continues.
- `seen` after a turn is `thread.log.len()`: every message of the log has now been shown, and `log[seen]` will be the
  answer.

### 1.9 Deleting Gemini chats

- **Trash** (`crates/server/src/trash.rs:93`): `store.retire(session, "trashed")` after `trash_session`. Trash, not
  purge: a trashed chat must not sit in his Gemini history for 30 days. A restored chat simply replays (row 2).
- **Replaced** (`start_thread` over an old row, or the in-hop fallback): `replaced`.
- **Idle:** the daily job that purges old trash (`crates/server/src/trash.rs:219`) also retires threads with
  `used_at` older than 7 days. Comma expires its own records after the same 7 days, so the chat goes even if Asterick's
  database is lost.
- **Setting off** (`reuse_chat = false`): every row is retired (`off`).
- **The sweeper:** in the same job, and once right after a retire: for each `due_retired`, call `gemini_forget`
  through the existing bridge path (`crates/server/src/neon.rs:249`, `/gemini/forget`). `deleted: true` or
  `known: false`: drop the row. `later: true`: `tries + 1`, next try after 1 min, 10 min, 1 h, then daily. A retired
  row never blocks a chat.

### 1.10 Safety

- Asterick never deletes anything itself. It names an id; Comma deletes it only if the id is in `commaGeminiRegistry`
  (a chat enters only when its id first appears in a tab Comma was driving, right after Comma's own send) and the five
  checks of the tab-manager design 3.3 hold: registry state, URL, first-turn probe, the row's own menu button, the
  delete dialog's own text.
- An id Asterick names that Comma does not know: `known: false`, nothing is clicked.
- `chat_id` for a turn is accepted only for a registry id in state `conversation`, on the same `/u/N`, with the same
  account label. Anything else is `bad_args` or `chat_gone`. So Asterick can never type into one of his own chats,
  even with a corrupt row.
- A corrupt registry is treated as empty for deleting (unchanged), and every thread then answers `chat_gone`.
- Private and locked chats never reach a cloud hop, so they never get a row.
- The caps (20 an hour, 40 a day) and the pacing are unchanged: reuse sends the same number of prompts.

### 1.11 Tests

Rust, pure (`gemini_thread.rs`):

- `plan`: one test per row of the table in 1.4, each asserting the `why`.
- digests are stable across two runs and differ on a one-character edit; the chain differs when two messages swap.
- `delta_text`: results framed with the stored code and the tool names of the previous assistant message; the note
  only when its digest changed; the three re-brief forms; a subset tool list counts no re-brief.
- `tt::fit` on a delta of two 40,000-character results stays under 28,000 and keeps the user's message whole.

Rust, store: migration 0051 applies on a copy of a real database; `begin_turn` is false on a `busy` row;
`start_thread` moves the old id to `gemini_retired` in one transaction; `retire` on trash; the retry times.

Rust, router with a mock bridge (wiremock, as `client`'s tests do):

- `chat_changed` with `sent: false` on a continue: a second request follows with no `chat_id`, a different
  `request_id`, the full transcript; the caller sees one answer and no error; the old id is in `gemini_retired`.
- `timeout` on a continue: no second request; the row is `busy`; the next call is `Fresh("unsettled")`.
- `busy` (queue full) on a continue: the row is `ready` again.
- a dropped stream settles nothing.

Rust, agent (the guard against "never reuses"): a scripted bridge, one chat. Request 1 has no `thread`. Request 2 has
`thread: true`, no `chat_id`, the full transcript. Request 3 (a tool result) and request 4 (the next user turn) carry
`chat_id` and exactly one message. Then Ask again: request 5 has no `chat_id`. Then a model switch and back: no
`chat_id`.

Comma, pure (`gemini-registry.test.ts`, `gemini-queue.test.ts`): conversation transitions; a conversation is never
`deletable`; expiry and the cap of 30; `driftVerdict` for each row of 1.7; the `chatId` lock and lane preference.

Comma, flow (`gemini-flow.test.ts` with `gemini-fake-page.ts`):

- a continue types only the delta, presses no New chat and no Temporary toggle, reads the answer after `baseline`;
- `chat_gone` and `chat_changed` type nothing and report `sent: false`;
- an empty answer on a conversation is not retried in a new chat;
- a one-shot on a lane parked on a conversation presses New chat and deletes nothing of the conversation;
- `gemini_forget` deletes a conversation through the five checks and refuses an unknown id;
- two turns of one chat run one after the other; the same `request_id` is never typed twice.

Fixtures (personal parts blanked): `gemini-conversation-3-turns.html`, `gemini-chat-gone.html`,
`gemini-conversation-long.html` (for `topLoaded`).

Bridge (`gemini-chat.test.ts`): `thread` and `chat_id` are passed on; the three codes are refunded.

### 1.12 Live plan: 6 Gemini prompts at most

Rules: one new Asterick chat on Neon, thinking Low, a scratch folder. At least 20 s between prompts. A CAPTCHA or a
sign-in page: stop, click nothing, report. Read `timings` from each run's footer or trace.

| Step | Prompts | Do | Pass |
| --- | --- | --- | --- |
| L1 | 1 | Ask: `Remember the word PLUM-41. Reply with OK only.` | `thread: oneshot`, `temporary: true`, nothing new in Gemini's sidebar |
| L2 | 1 | Ask: `Which word? Reply with the word only.` | `thread: fresh:first`; answer `PLUM-41`; one new chat in the sidebar; a row in `gemini_threads` |
| L3 | 2 | Ask: `Use write_file to save that word to plum.txt, then tell me how many characters it has.` (two requests: the question, then the tool result) | both `thread: continue`; `type` under 300 ms each; the Gemini chat shows the question and one `TOOL RESULT` message, not the transcript again; the file exists; the sidebar still has one chat |
| L4 | 1 | In Edge, delete that Gemini chat by hand. Ask: `Reply with DONE-4 only.` | one user bubble in Asterick; `thread: fresh:chat_gone`; exactly one prompt typed; a new row |
| L5 | 1 | Close the Gemini lane tab (or wait for it to close). Ask: `Reply with DONE-5 only.` | `thread: continue` with `load:open-chat`; answer `DONE-5` |
| L6 | 0 | Trash the Asterick chat. Watch the Gemini sidebar for a minute. Read `gemini_status.cleanup`. Open the L5 chat URL | the chat is gone from the sidebar; the URL lands on `/app`; `gemini_retired` is empty. Also note here, from the L5 page read: did the page show every turn at once (`topLoaded`)? |

Not in the live plan, because it would cost prompts: the before and after of `type` and `first_text` on a 30-message
chat. Read them from the traces of ordinary use over a day instead; expect `type` to fall from 400 to 2,200 ms to
under 300 ms, and the fresh rate (`fresh:*` over all thread turns) to be under one in five.

### 1.13 Build order (each step shippable alone)

1. Comma: `conversation` state, `thread` and `chat_id`, `openConversation`, `driftVerdict`, the queue lock, forget.
   Bridge: the two fields, the refund. Nothing calls it yet.
2. Asterick: migration 0051, the store module, `Thread` on `ChatRequest`, `gemini_thread.rs`, the router branch behind
   `reuse_chat` (default false at first), the tee, the trace word.
3. Trash and the sweeper.
4. The live plan; then `reuse_chat = true`.

## 2. Bundle and speed leftovers

### 2.1 What is in the chat entry (measured today)

`npx vite build --sourcemap` into a scratch folder outside the repo (`web/dist` was not touched). The entry
`index-*.js` is **881 KB raw, 282.6 KB gzip**, and it imports no other chunk statically. Shares below come from the
source map; the gzip column is each part's share of the entry's gzip size, so it is an estimate.

| Part | Raw | Gzip, about | First paint needs it |
| --- | --- | --- | --- |
| React, `react-dom`, scheduler | 218 KB | 66 KB | yes |
| Markdown: `react-markdown`, `remark-gfm`, micromark, mdast, hast, `property-information` | 164 KB | 57 KB | only when a turn is on screen |
| `src/chat` (of which `parts/` 64 KB raw) | 131 KB | 39 KB | partly |
| Motion: `motion-dom`, `framer-motion`, `motion-utils` | 121 KB | 43 KB | no |
| `src/kit` (`arc` 42 KB raw, `affect` 25 KB raw) | 73 KB | 23 KB | partly |
| `react-router` | 39 KB | 13 KB | yes |
| TanStack Query | 35 KB | 10 KB | yes |
| `src/shell` | 21 KB | 7 KB | yes |
| `lucide-react` | 20 KB | 6 KB | yes (already one import per icon) |
| `src/api.ts`, `src/x`, `src/jobs`, `src/ui`, the rest | 40 KB | 13 KB | partly |

What the brief asked about, answered:

- **Sucrase** is not in the entry. It is already its own chunk (`artifactBuild`, 48 KB gzip), with
  `react-dom/server` (`server.browser`, 62 KB gzip), both loaded by `ArtifactPreview` on first use. Nothing to do.
- **A highlighter** does not exist: `kit/affect/CodeBlock.tsx` is 5 KB of its own code. Nothing to do.
- **A diff library** does not exist in `package.json`. Nothing to do.
- **Icons** are 6 KB gzip, tree-shaken. Leave them.
- **Motion** already loads its layout and drag features on demand (chunks `layout-fetched`, `drag-measure`). The
  43 KB is the animation core, pulled in by the full `motion` component in 40 files.

The floor that cannot move is about 100 KB gzip (React, router, Query, shell, icons). Reaching 180 KB means taking
about 100 KB out; the three cuts below give about 95 to 105 KB. Expect to land between 178 and 190 KB; treat 190 KB
as a pass if the markdown chunk is preloaded.

### 2.2 Ranked by impact

| # | Change | Entry saving (gzip) | Effort | What he notices |
| --- | --- | --- | --- | --- |
| 1 | Markdown in its own chunk, fetched in parallel | about 57 KB | small | the shell and composer paint sooner on a cold load, most over the phone tunnel |
| 2 | Motion: `m` plus `LazyMotion` with features loaded after paint | about 25 to 30 KB (UNVERIFIED, measure) | medium, mechanical | same |
| 3 | Preload the two fonts of the first screen | 0 | tiny | no font swap and no reflow on every cold load |
| 4 | Palette, shortcut sheet, picture cards, artifact card, terminal pane on first use | about 10 to 14 KB | small | nothing visible |
| 5 | `content-visibility` on settled old turns | 0 | medium | long chats: opening the side pane and resizing stop stuttering |
| 6 | `remark-gfm` without its to-markdown half | 0 in the entry, about 7 KB in the markdown chunk | small | nothing visible |
| 7 | Comma partials as suffixes | 0 | small | nothing visible; less work on long code answers |

On this machine the page loads from 127.0.0.1, so items 1, 2 and 4 are worth about 30 to 60 ms of parse time locally
and real seconds only through the tunnel. Item 3 is the one seen on every load.

### 2.3 The cuts

**1. Markdown.** `components/Markdown.tsx` is imported by `chat/TurnView.tsx` (and by two lazy places).

- New `components/MarkdownLazy.tsx`: `const load = () => import("./Markdown"); const Lazy = lazy(...)`, and it calls
  `load()` at module scope, so the fetch starts while the entry is still being parsed.
- The fallback inside `Suspense` is the same text in a `div` with `white-space: pre-wrap` and the reading font, so the
  height is close and the swap is one frame. Never a spinner.
- `vite.config.ts`: `build.modulePreload` already covers dynamic imports' dependencies; also add the chunk to
  `index.html` with a `modulepreload` link from the plugin in item 3 (match `/Markdown-.*\.js$/`).
- Test: `ui/tests` render of a stored turn shows its text before the chunk resolves and the same text after.

**2. Motion.** In `main.tsx`: `<LazyMotion features={() => import("./kit/motionFeatures").then((m) => m.default)} strict>`
with `kit/motionFeatures.ts` exporting `domAnimation`. Then `motion.` becomes `m.` in every file (`import * as m from
"motion/react-m"`), a mechanical edit in 40 files. `strict` makes a stray `motion.` throw in development.

- The entry files that use `layout` or `layoutId` (`kit/arc/ChatThread.tsx:270`, `kit/arc/SegmentedControl.tsx:118`,
  `kit/board/SidebarRail.tsx:54`, `chat/parts/ImageCard.tsx:117`) need `domMax`. Load `domMax` in the same lazy
  import: the point is to take it off the entry, not to make it smaller.
- Before features arrive an `m` element renders in its final state with no animation. Check the first paint: nothing
  may start at `opacity: 0` and wait (use `initial={false}` on what is on screen at load).
- `animate` from `motion/react` (in `ToastStack`, `Meter`, `ChatThread`, `ChatComposer`, `CommandPalette`) pulls the
  timeline and sequence code (about 9 KB raw). Use `animate` from `motion/mini` where only a value or a style is
  animated.
- Measure after the first ten files: if the entry does not fall by at least 20 KB gzip in this motion version, stop
  and keep `motion`.

**3. Fonts.** `main.tsx` imports four `@fontsource-variable` style sheets; `web/dist/index.html` has no preload, so
each font is found only after the CSS is parsed and text is laid out. Files: Geist latin 29 KB, Source Serif roman
latin 51 KB, Geist Mono latin 23 KB, Source Serif italic latin 52 KB.

```ts
// ui/vite.config.ts
function preload(fonts: RegExp[], modules: RegExp[]): Plugin {
  return { name: "asterick-preload", transformIndexHtml: { order: "post", handler(_html, ctx) {
    const files = Object.keys(ctx.bundle ?? {});
    const link = (file: string, attrs: Record<string, string | boolean>) => ({ tag: "link", attrs: { href: `/${file}`, ...attrs }, injectTo: "head-prepend" as const });
    return [
      ...files.filter((f) => fonts.some((r) => r.test(f))).map((f) => link(f, { rel: "preload", as: "font", type: "font/woff2", crossorigin: true })),
      ...files.filter((f) => modules.some((r) => r.test(f))).map((f) => link(f, { rel: "modulepreload", crossorigin: true })),
    ];
  } } };
}
// preload([/geist-latin-wght-normal-.*\.woff2$/, /source-serif-4-latin-wght-normal-.*\.woff2$/], [/Markdown-.*\.js$/])
```

- `crossorigin` is required on a font preload even on the same origin; without it the font is fetched twice.
- Preload Geist and Source Serif roman only. Add Geist Mono only if the network panel shows it requested before first
  paint on `/` (a preloaded font that is not used within 3 s logs a warning and wastes 23 KB). Never the italic.
- Test: a build test that `index.html` holds exactly those two font links and that each `href` exists in `assets`.

**4. First-use chunks.** All are static imports today.

- `shell/Shell.tsx:5,15`: `CommandPalette` (`components/` 3 KB plus `kit/arc/CommandPalette.tsx` 9 KB raw) and
  `ShortcutSheet` are rendered always. Keep a 10-line key listener in `Shell`; `lazy()` the two on the first Ctrl+K
  or `?`. This also takes `x/pilot.ts` (4 KB) out of the entry.
- `chat/parts/ImageCard.tsx` (12 KB), `ImageLightbox`, `ImageDeveloping`, `imageFailure.ts`: one lazy `ImageParts`
  chunk, loaded when a turn holds a picture or the Image chip is used. `imageReducer.ts` stays if `runs.tsx` needs it.
- `chat/parts/ArtifactCard.tsx` (7 KB) and `chat/TerminalPane.tsx`: lazy on first use.
- Give each a fallback with a fixed height, so nothing jumps.

**5. `content-visibility`, safely.** It was skipped because the scroller has `overflow-anchor: none`
(`kit/arc/chat-thread.module.css:4`): with a guessed `contain-intrinsic-size`, every old turn snaps from the guess to
its real height as it scrolls in, and with anchoring off the text moves under his eyes. Do it so that no height is
ever a guess:

- Only a turn that has been laid out once gets it. One shared `ResizeObserver` writes each stored turn's height to its
  own style, `contain-intrinsic-block-size: auto <measured>px` (written to the element, not to React state). One
  `IntersectionObserver` (root: the scroller, margin 1,000 px) adds the class `settled` to turns outside it.
  `.settled { content-visibility: auto; }`.
- Never on: the live turn, the last four turns, a turn with an open popover or menu
  (`.turn:has([data-state="open"]) { content-visibility: visible; }`), a turn being measured for the first time.
- `content-visibility: auto` applies paint containment even on screen, so anything that draws outside the turn's box is
  clipped: shadows, focus rings, a hover menu that is not in a portal. Check the tool row menu and the image card's
  shared-element move (`layoutId`): the lightbox must be in a portal, and the turn needs enough inline padding for its
  shadows.
- Scroll anchoring: set `overflow-anchor: auto` on the scroller while he is scrolled away from the bottom, and `none`
  while pinned (`kit/arc/follow.ts` owns the bottom then). A stale height after a width change is then absorbed by the
  browser while he reads history, and re-pinned by `follow.ts` at the bottom.
- First open still lays every turn out once; the gain is every later reflow (the terminal pane opening, a window
  resize) and paint. **Measure first** on chat 101 in the Performance panel: layout time when the side pane opens, and
  per streamed delta. If the pane opening costs under 16 ms, do not build this.
- Tests: a DOM test that `settled` is never on the last four turns, the live turn or a turn with an open menu; a
  manual check that find-in-page and a jump to an old turn land on the right line.

**6. `remark-gfm`.** It registers the to-markdown halves too, so `mdast-util-to-markdown` (17 KB raw), `markdown-table`
and friends ship although nothing here writes markdown. Replace it with a 12-line local plugin that adds
`micromark-extension-gfm` to `micromarkExtensions` and `gfmFromMarkdown()` to `fromMarkdownExtensions` (drop the
footnote extension if footnotes are not styled). UNVERIFIED that the to-markdown code shakes out; measure the chunk.

**7. Comma partials as suffixes.** `web` `streamPartials` (about line 1352) sends the whole stable text every 250 ms
(`reportPartial(requestId, seq, stable)`), and `chatroute` `DeltaFeed` cuts the delta out again. A 100 KB code answer
over 60 s is about 24 MB of JSON through the service worker. Change the message to
`{ kind: "partial", request_id, seq, at, add }`: `at` is the length already sent, `add` the new suffix.

- `BridgePartialSchema` (`jobs/packages/shared/src/agent.ts:96`) accepts both shapes for one release.
- `DeltaFeed.next`: when `at` equals its own length, emit `add`; when it does not (a lost message), emit nothing until
  `done` (the final text is authoritative, as today).
- Do it together with the reset in 3.3, which changes the same message.
- Tests: `gemini-chat.test.ts` for in-order, a gap, and the legacy shape.

## 3. Bugs from the after-retest: root cause and fix direction

Evidence: `docs/design/ui-capability-gif-test-after.md` (chat /c/106), the GIFs in `C:\coding\_scratch\ui-gifs-after\`,
and the stored messages of chat 106 read from `data/asterick.sqlite` (read only). Each cause is marked **Proven** (the
code and the stored data show it) or **Likely** (what would settle it is named). Numbers are the coordinator's; the
order to fix them in is section 4.

### 3.1 Retry re-sends the prompt as a second user bubble. Proven

The stored log of chat 106 shows it: messages 11 and 17 are the same question, with four tool steps between them; 5
and 8 are the same picture request, each followed by its own failed call.

- "Try again" is not a retry. It is an ordinary new message with the old text:
  `ui/src/chat/ChatPage.tsx:253` `run.drawing ? chat.draw(run.drawing) : send(run.user ?? "")`.
- The server skips the second append only when the newest message in force is that same user message
  (`crates/server/src/routes.rs:460-464`, `reused`). After a tool ran, the log ends with a tool result, so `reused` is
  false and `agent.answer` stores the question again. "Did not start answering" fails with the log ending on the
  question, which is why that one case is right.
- A picture: `draw_turn` appends the user message with no check (`crates/core/src/agent.rs:807-809`), and the card's
  own Try again does the same (`ui/src/chat/parts/ImageCard.tsx:276` `draw(askOf(part))`).

Fix: make Retry an intent, not a text match.

- New `Run::Retry` (body `{ "retry": true }`, no text). In `stream_run`: allowed when the last user message in force
  has no final answer after it (no assistant message with empty `tool_calls`). It runs `agent.run(session, ..)` on the
  log as it stands, so finished tool steps are kept and no file is written twice; `before = shown.len()`; the live
  user is `None`. Anything else: 409.
- Keep the text match as it is for old clients, and widen it the same way (same question, no final answer after it).
- `liveAgain` in `ChatPage.tsx` calls the retry; mirror the rule in `expectedBefore` (`ui/src/chat/turns.ts:112`).
- Pictures: `DrawArgs` gains `again: bool`. In `draw_turn`, when `again` and the last user message in force equals
  `shown` and only its failed call and result follow, skip the append and mark that failed call and result superseded
  (`supersede_answer` already does exactly this). `ImageCard.tsx:276` and `ChatPage.tsx:253` pass `again: true`.
- Gemini reuse (section 1) reads the same log: a retried tool turn is then `Fresh("unsettled")`, once.

Tests: `crates/server/src/app_tests.rs` (beside the test near line 1066): a log of user, assistant call, tool result;
retry; one user message stored and the run continues from the tool result. `agent.rs`: two `draw_turn`s, the second
with `again`, store one user message and one call in force. `ui/tests/turns.test.ts`: `expectedBefore` for a retry.

### 3.2 No search card for a Neon web search. Likely (Comma reads no sources)

What is proven: the reply stored for the search answer (chat 106, message 35) has no `sources`, and its text has the
sources written as prose with one inline link. Every link after Comma is intact and has no condition: the bridge
passes the result whole (`jobs/apps/api/src/gemini-web.ts:214`), `client` emits `ChatEvent::Sources`
(`comma.rs:408-411`), the agent emits and stores it (`agent.rs:1211-1213`), and the UI draws the slip from the event
or from `reply.sources` with no `web_search` call needed (`ui/src/chat/turns.ts:222`).

The weak link is the page read. `comma/lib/gemini-page.ts:247` looks for links only inside six guessed holders:
`source-footnote, sources-carousel-inline, sources-list, source-inline-chip, [data-test-id="sources"], .source-list`.
The only fixture is hand-written (`gemini-web.test.ts:84`). Either today's Gemini uses other elements, or Gemini
answered without its search and there were no source links at all. The answer's HTML settles it.

Fix:

1. Capture one real grounded answer with `gemini_snapshot` (one prompt, in the retest) into
   `comma/lib/fixtures/gemini-grounded.html`.
2. Move the holders into `gemini-selectors.ts` as control `sources`, with the health check and drift report every
   other control has.
3. Fallback when the holders give nothing: external `a[href]` links in the answer body (`case 'a'` at
   `gemini-page.ts:217` already sees them), at most 12, http and https only, never a `google.com/search` link.
4. If the snapshot shows no link at all, the slip cannot be honest; then leave the text as it is and close the item.

Tests: `gemini-web.test.ts`: the captured page yields its sources; a body with only inline links yields them; a body
with none yields none. `comma.rs`: `finish` under `tt::read_stream` still gives `Sources` before `Done`.

### 3.3 Code and prose arrive in one chunk. Code: Proven. Prose: Likely

The stored timings show there was time to stream: the artifact answer (message 29) had its first text at 5.3 s and
ended at 29.1 s; the essay (message 37) 4.7 s and 17.0 s; the first answer (message 2) 7.4 s and 11.1 s.

**Code (proven).** Every Neon chat turn carries the tool protocol (`reply.tools: true` on all of them), so the reply
passes through `tt::read_stream`. Its reader holds **every** fenced block until the fence closes, whatever its label,
because any fence may turn out to be a tool call: `tt` line 379, `fence_open(trimmed)` sets `State::Held`, and `held`
(line 422) shows nothing until `closes`. Message 29 starts with a `javascript` fence on its first line, so all 24 s of
it were held. Comma did its part (`rules` `stablePrefix` streams a named fence line by line).

Fix in `tt` `Reader`: decide early whether a held block can still be a call.

- A block named `tool`, `tool_call` or `tool_use`, or with no label, or labelled `json`: held, as today.
- Any other label: look at the first non-blank body line. It starts with `{` or `[`: held, as today (the test
  `any_fence_label_holding_a_call_to_a_known_tool_is_a_call` stays true). Anything else: it is code. Show the fence
  line and what was held, move to a new `State::Code { fence }`, and show each further line as it comes until the
  fence closes.
- The caption line Gemini writes above a block ("Code snippet") stays swallowed.

Tests in `tt`: a `javascript` block fed line by line shows each line before the fence closes; a `javascript` block
whose body is a call to a known tool is still a call and shows nothing; a `json` block is held.

**Prose (likely).** Nothing in Asterick holds prose: `feed` shows an unfinished line unless it could become a fence
(line 340), `comma_how` does not buffer a chat (`router.rs:295`), the bridge forwards each delta
(`jobs/apps/api/src/app.ts:375-380`), the UI folds `text_delta` on the next frame, and the status lines beside it did
update in the GIFs. So the deltas were most likely never sent. Three suspects, in order:

1. **A rewrite locks the stream.** `web` `streamPartials` (about line 1352) sends only when
   `stable.startsWith(sent)`, and the bridge's `DeltaFeed.next` (`chatroute`) has the same rule. Gemini re-renders its
   markdown while it writes; one changed character in the part already sent (a list number, a citation mark, a bold
   that closes) and no partial is sent again until `done`.
2. **The page reads fail quietly.** Each read has a 5 s limit and `.catch(() => undefined)` while the watch script runs
   in the same tab.
3. **Gemini fills the page in one burst** in a hidden tab. Then nothing can be done on our side.

Fix and proof together:

- Count, in `streamPartials`, and return in `timings`: `partials` (sent), `partial_rewrites` (skipped by the
  `startsWith` rule), `partial_fails` (reads that failed), `partial_first_ms`. One ordinary Neon answer then names the
  suspect; no extra prompt is needed.
- Fix suspect 1 whatever the count says, it is cheap: when the stable text no longer starts with what was sent, send a
  reset (`{ seq, at: 0, add: stable, reset: true }`, the message shape of 2.3 item 7), at most one a second. The bridge
  emits `delta` with `reset: true`; `client` `Reader.absorb` turns it into `ChatEvent::TextReplace`. `DeltaFeed` then
  never goes deaf.
- Tests: `gemini-flow.test.ts`: a fake page whose second read changes an early character still yields later
  partials; `gemini-chat.test.ts`: `DeltaFeed` after a reset; `comma.rs`: a reset delta is a `TextReplace`.

### 3.4 Tool cards collapse into one row. Proven (not where the plan looked)

Live and stored turns are grouped by the same code (`blocksOf` and `ToolCalls`; `ui/tests/turns.test.ts:145` asserts
four file writes are one group of four in both). The jump has three other causes:

- **One card becomes a group.** `ui/src/chat/ToolRow.tsx:214` `if (tools.length === 1) return toolCard(first);`. When
  the second call arrives the bare card is swapped for a group: a head row appears above, the cards indent, and the
  first card is mounted again, which loses its open state and its Undo.
- **The head changes its words.** `ui/src/kit/affect/ToolCall.tsx:230`
  `const title = running ? (current.name ?? "Using tools") : (label ?? count);`: the running call's name, then
  "Wrote a file 4 times" when the run ends.
- **Live-only parts split groups.** `ui/src/chat/blocks.ts:27` ends a group at any part that is not a tool; `command`
  parts (`ui/src/chat/parts/commands.ts:25`) and live notes exist only while the run is live, so a turn with a command
  regroups when it is stored.

Fix:

- In `ToolCalls`: while the turn is live or is the newest turn, draw the cards flat, with no head and no indent, each
  keyed by its call id so none is mounted again. The collapsed head ("Wrote a file 4 times") is used only for a turn
  that is already old when it mounts. Nothing he watched being drawn ever changes shape.
- In `blocksOf`: skip `command` parts the way `progress` is skipped, so they never end a group.
- Undo stays on each card, because the card is never replaced.

Tests in `ui/tests/turns.test.ts`: `run_command`, `command_output`, then a second call give the same blocks live and
stored; a pure `groupMode(count, open)` is `flat` for any count while open and `collapsed` only for an old turn.

### 3.5 Stop leaves the real dev server running. Likely (the kill follows parent links that are broken)

- `start_process` starts Git Bash detached, out of the server's job, with no job of its own:
  `crates/core/src/processes.rs:233` `command.creation_flags(DETACHED_FLAGS | CREATE_BREAKAWAY_FROM_JOB)`.
- Stop is `taskkill /T /F /PID <pid>` on that first pid (`processes.rs:260`). `/T` walks parent-pid links. Under Git
  Bash each `exec` in the chain (bash `-c`, then npm's own shell script, then node) ends the parent, so
  `node ... vite.js` no longer hangs off the pid that is killed. `data/processes/processes.json` shows 33028 was the
  first bash, not npm.
- `stop()` then writes `known.ended = true` without looking (`processes.rs:135`); lines 68 and 103 call a process ended
  when that first pid is gone.
- `run_command` does not have the hole: `crates/core/src/tools/spawn.rs:111-115, 156-163` put it in a kill-on-close job
  (`win32job`, already in `crates/core/Cargo.toml:33`).

To settle "Likely": start the same command by hand and read the parent chain (`Get-CimInstance Win32_Process`).
The fix is right either way.

Fix:

- `Detached::start`: right after the spawn, put the process in **its own job object**, without kill-on-close (a
  background process is meant to outlive the call, and today it outlives a server restart). Children join the job on
  their own and cannot leave it. Keep `CREATE_BREAKAWAY_FROM_JOB` so it leaves the server's job first.
- Name the job `Local\asterick-proc-<id>` so a restarted server can open it again by name. UNVERIFIED that `win32job`
  2 can name a job; if not, about 40 lines of `windows-sys` (`CreateJobObjectW`, `OpenJobObjectW`,
  `AssignProcessToJobObject`, `TerminateJobObject`, `QueryInformationJobObject`). Fallback if names are not wanted:
  store the job's member pids with their start times in `processes.json` and `taskkill /F` each.
- `kill_tree`: `TerminateJobObject`. Then `taskkill /T /F` on the first pid as before, for a process that got out
  before it was assigned.
- The gap between spawn and assign is the same small one `run_command` has. Closing it fully needs
  `CREATE_SUSPENDED` and a resume, which `std` does not offer; do not build that now. The check below catches a miss.
- **"Ended" must be checked.** `stop()` and `of()` say ended only when the job has no live member and, when the entry
  has a `url`, its port refuses a connection (three tries over 3 s). Otherwise Stop returns an error naming the pids
  still alive, the pane keeps the row with "still running", and `ended` stays false.
- On start, `open()` reopens each job by name; a job with no live member is ended. Fix the tool's words to match
  (`crates/core/src/tools/process.rs:60`).
- Not Windows: `kill -TERM -<pid>` on the process group, as now, then the same check.

Tests: `processes.rs`: a fake `kill_tree` that returns Ok while a member lives makes `stop` fail and leaves `ended`
false. A Windows-only test: start a script that `exec`s a listener on a free port; Stop; the port refuses and the row
is ended.

### 3.6 The process list is missing in an open tab until a reload. Proven

- The list polls only when its own data already holds a running process:
  `ui/src/chat/BackgroundProcesses.tsx:17`
  `refetchInterval: (query) => ((query.state.data ?? []).some((process) => !process.ended) ? 5_000 : false)`.
  An empty list never polls.
- Nothing else refreshes it: `settle` in `ui/src/chat/runs.tsx:201` does not list `["chat-processes", session]`, no
  tool result touches it, and the server has no process event (`ui/src/shell/serverEvents.ts:103-134`,
  `crates/core/src/processes.rs`). Focus refetch never fires in a tab that already has the focus.

Fix:

- In the run loop of `runs.tsx`: on `tool_finished` of `start_process`, `stop_process` or `process_status`, invalidate
  the processes key. Add the key to `settle`.
- In `useBackgroundProcesses`: also poll every 5 s while this chat's run is live.
- Other tabs and the phone: the server sends `{ "type": "processes", "session": n }` on start, stop and when a process
  is found ended; `useServerEvents` invalidates the key.

Tests in `ui/tests/runs.test.ts`: a pure `touchesProcesses(event)` is true for a finished `start_process`; a pure
`processPollMs(data, running)` is 5,000 for an empty list while a run is live and `false` when idle and empty.

### 3.7 Ctrl+Z did not undo a trash. Likely (the key never arrived as Ctrl+Z, or the restore failed silently)

The app's rule is right and no branch of it swallows the retest's case. The handler is on `window`; the trash toast
carries `shortcut: "undo"` (`ui/src/shell/Sidebar.tsx:250-254`); `ui/src/kit/arc/toastKeys.ts:16-18` ignores Ctrl+Z only
when the focus is in a field that holds text, when Alt or Shift is down, or when the toast is not in front
(`ui/src/kit/arc/ToastStack.tsx:357-367`). A focused button or the body passes.

Two causes remain:

1. **The tester's key was not a Ctrl+Z.** When real keys fail, Comma falls back to a page script
   (`comma/lib/tools.ts:485` `catch { return inPage(context, pageKey, [keys]); }`), and `pageKey`
   (`comma/lib/page-scripts.ts:599`) sends `key: "ctrl+z"` with no `ctrlKey`. `isUndoKey` rejects that at once. Comma's
   reply text says which path ran ("real keys" or not).
2. **The restore failed and nobody was told.** `Sidebar.tsx:275` `onClick: () => void undo(wasOpen)` has no catch and
   the toast is dismissed first.

Fix: `pageKey` parses `ctrl+`, `shift+`, `alt+`, `meta+` and dispatches the bare key with the flags set. `undo`
catches, keeps or re-raises the toast, and says "Could not restore the chat" with Try again.

Tests: `comma/lib/keys.test.ts`: the fallback for `ctrl+z` dispatches `key: "z"` with `ctrlKey: true`.
`ui/tests/phase8.test.ts`: Ctrl+Z with `{ field: true, hasText: false }` is an undo; a restore that rejects shows the
error toast.

### 3.8 Both pictures failed with "Gemini made no picture". Likely (the picture was not seen on the page)

What is proven:

- Both failures are stored as `no_image`, "Gemini answered in words instead of drawing.", **with no `detail`** (chat
  106, messages 7 and 10). `images.rs:775` stores the detail whenever there is one, so the answer's text was empty.
- That is the watch's `words` exit: `comma/lib/gemini-page.ts:137`
  `sample.pictures === 0 && !sample.picturePending && sample.textLength > 0 && quiet >= Math.max(quietMs, 15_000)`,
  then `web` lines 1236-1239 throw without looking at `answer.images`. Setup, the drawing time and 15 s of quiet give
  41 to 45 s.
- So for 15 s the answer held some text (button labels count) and nothing that matches
  `picture: css('generated-image img', 'single-image img')` (`comma/lib/gemini-selectors.ts:37`).

What it is not:

- **Not Temporary chat.** `useTemporary` needs `mode === 'text'` (`rules` line 215), the pre-warm only presses New chat
  (`web` line 991), and New chat turns Temporary off. A Temporary refusal would also have text, and would be
  `refused` with a quote.
- **Not the prompt.** Asterick sends it unchanged (`crates/core/src/images.rs:470`); `imagePrompt` only puts
  "Create an image:" in front when no image word is there (`rules` lines 204-207).
- **Not the new picture stall rule**: polish 4.6 was never built for pictures (`web` line 1392, `&& !wantPicture`).

Ranked causes:

1. **The picture's elements changed.** Gemini now has an "Images" mode in the composer (seen in the tab live test
   today); the answer most likely holds the picture in other elements. Pictures passed this morning with the same
   selectors, so this is a change on Gemini's side or a staged rollout.
2. **No image tool is ever picked.** `settleTools` only keeps a chip that is already there (`web` line 565) and
   `tools-menu` matches `^tools$` (`gemini-selectors.ts:70`), which the current page ("Upload & tools") does not have.
   Gemini may then answer with a card that is not a picture.

To settle: one failing picture request with the failure fields of 3.9 (`paths`, the last sample,
`answer.images.length`) and one `gemini_snapshot` of the answer.

Fix:

- In the `words` branch: read the answer first; when `answer.images` is not empty, go on to fetch them instead of
  throwing. `geminiRead` already finds pictures its own way.
- Widen `picture` and `picture-pending` from the snapshot, and add both to `checkHealth` so a drift is reported as
  `selector_drift: picture`, not as "no picture".
- Image mode never runs in Temporary: before typing, if the page reads Temporary on, press New chat (a guard; it costs
  nothing when off).
- Pick the image tool through "Upload & tools" when it is offered (selector from the snapshot).
- Build the 4.6 rule for pictures: no drawing mark and no picture 45 s after the send, or the mark gone and no picture
  for 15 s, is `no_image` with what the page said.

Tests in `comma/lib/gemini-flow.test.ts`: an answer with a bare `<img>` and button text returns the picture; a page
with Temporary on gets New chat before an image is sent; a fixture from the snapshot.

### 3.9 Neon was flaky: 3 of about 14 calls. Likely (one stall rule, one typing limit)

- **"Did not start answering" is one rule**, not two: `stalled` from `web` line 1393, decided by
  `comma/lib/gemini-web-rules.ts:64`:
  `if (!read.sawText) return read.now - read.sentAt >= (read.high || read.thinking ? STALL_START_THINKING_MS : STALL_START_MS) ? 'no_start' : null;`
  (60 s, or 150 s when thinking). The "fast-fails" and the "60 s stall" in the report are the same card
  (`crates/core/src/providers/gemini_reply.rs:188`).
- Three things make it fire on a healthy answer:
  1. `streaming` (the Stop button is showing) is ignored before the first word. Polish phase 4 said to count it.
  2. `thinking` is taken from the last sample only; a thinking mark that flickers off for one sample drops the limit
     from 150 s to 60 s.
  3. `high` comes from the request (`web` line 1216), not from what the tab is set to. A lane left on High by another
     chat thinks for longer than 60 s under a request that asked for nothing.
- **"The prompt could not be typed"**: `web` line 629 allows 1,000 ms for the composer to show the text after one
  `Input.insertText`. The stored timings of this very chat show `type` at 607, 1,435, 2,049, 2,651 and 3,181 ms: the
  full-history prompts are too long for 1 s. The check also turns newlines into spaces, which the composer's text does
  not have.
- Nothing fails before the send with these words; the warm page, lane B and the 3 s gap are not causes. But `open`
  was 2.9 to 9.0 s on four of the five stored answers (30 to 130 ms when warm), so the lane tab was opened anew for
  most calls. That is worth a look with the `paths` below (see 3.10: the tester's tabs and the Gemini lanes share the
  four places).
- A failure carries no timings (`web` lines 211-214 and 935; `client` line 394 logs successes only), which is why this
  cannot be proven from the retest.

Fix:

- `stallOf`: before the first word, `no_start` needs 60 s with no Stop button and no thinking mark seen **in any
  sample since the send**; with either, 150 s. Take High from the tab (`labelThinking(picked.label)`), or from the
  request, whichever is higher.
- `typePrompt`: wait `1,000 ms + 1 ms per 20 characters` (cap 6 s); compare with whitespace removed on both sides; on
  a miss clear the box and type once more before failing. Section 1 makes most prompts short, which removes the
  usual cause.
- `failurePayload` gains `stage`, `paths`, `timings`, `since_send_ms`, `streaming`, `thinking`, `prompt_chars`,
  `type_via`, `composer_chars`. `client` logs them and stores them as a `timings` note on the failed turn, as it does
  for a success.
- A request that failed before its send (`sent: false`) and is not a refusal is tried once more by the router's hop,
  with a new request id. Never after a send.

Tests in `comma/lib/gemini-flow.test.ts` and `gemini-web.test.ts`: a Stop button with no text for 61 s is not a stall,
and is one at 151 s; a thinking mark seen once keeps the long limit; a 20,000-character prompt that shows after 1.5 s
types fine; a failure reply holds `timings` and `paths`.

### 3.10 Comma tabs closed from outside, after the caller-tab fix. Likely (no rule proven)

- Three rules close a caller's tab, all in the one-minute sweep (`comma/entrypoints/background.ts:36`): idle, still
  blank after 20 s, and orphaned. `comma/lib/agent-tabs.ts:552`
  `if (blank || rules.now - last >= idleLimitOf(entry.runId, keep)) close.add(entry.tabId);`.
- The cap of four never closes a caller's tab: a full budget makes the new tab wait 90 s and then fail, and pressure
  only closes Gemini's lane B (`agent-tabs.ts:251-281`).
- `keep` is opt-in (`comma/lib/tools.ts:644` `if (a.keep === true) keepTabs(context.runId);`), per caller, 10 minutes
  from the last call that passed it, and documented only in `polish-plan.md:654`. The tester did not pass it, so it
  had the old 2 minutes. The bridge sends no "run ended" message; every call does not end a run.
- The idle rule explains one close at most: the tester's screenshots (`jobs/data/comma-shots/tester`) fall in 31 of
  the run's 35 minutes, with one gap over a minute (125 s).

Ranked causes for "every minute or so":

1. **A service-worker restart wipes the two maps** that say a caller is active (`agent-tabs.ts:84, 89`, `lastCall` and
   `keepers`, in memory). `lastUsed` on the tab is refreshed only by navigation tools, and `reopenEntry`
   (`agent-tabs.ts:392-398`) skips it, so a tab that was only read and screenshotted looks idle, and the sweep 5 s
   after start (`background.ts:25`) closes it. Edge may stop an extension worker that sits idle (the bridge socket
   normally keeps it up, so log each worker start to see how often it happens).
2. Edge discarded or reloaded the tab (the report says a recording "shows a reload").
3. The one 125 s wait.

There is no close log today, so none of this can be proven after the fact.

Fix:

- `planIdleClose` returns a reason for each tab it closes; the reason is logged and kept (last 50) in
  `storage.local`, and shown by `tabs_list`.
- `lastCall` and `keepers` live in `storage.session`, read back on worker start before the first sweep.
- Every tool call on a tab refreshes its `lastUsed` (`markBusy`), and so does `reopenEntry`.
- Keep by default: a caller with a call in the last 10 minutes keeps its tabs; `keep: false` asks for the old 2
  minutes. Document `keep` in the tool descriptions.
- When a call finds its tab gone, the reply says so: closed when, why, and that it was opened again.

Tests in `comma/lib/tab-cap.test.ts`: with both maps empty (a fresh worker), a tab screenshotted 30 s ago stays; a tab
closed by the sweep is reported with its reason on the caller's next call.

## 4. One pass, ranked by what he feels

Bugs first (small, independent, and three of them hide data), then reuse, then the bundle.

| # | Item | Why here | Where |
| --- | --- | --- | --- |
| 1 | 3.5 Stop leaves the server running | A process he was told is stopped still holds a port | `processes.rs` |
| 2 | 3.1 Retry doubles the question | Every failure; it also puts the question twice into the model's context | `routes.rs`, `agent.rs`, `ChatPage.tsx`, `ImageCard.tsx` |
| 3 | 3.8 Pictures fail | A whole feature is down | `web`, `page`, selectors |
| 4 | 3.9 Neon stalls and typing failures, with failure timings | One call in five failed; the timings make every later Neon bug provable | `rules`, `web`, `client` |
| 5 | 3.3 Streaming: code fences, the partial reset and counters | Every code answer is a 20 to 30 s blank wait | `tt`, `web`, `chatroute`, `client` |
| 6 | Section 1: Gemini chat reuse | 0.4 to 3.2 s of typing a turn, better context, and it removes the long-prompt typing failure | 1.13 |
| 7 | 3.6 Process list live | He cannot see or stop what was just started | `runs.tsx`, `BackgroundProcesses.tsx` |
| 8 | 3.4 Tool cards keep their shape | A jump at the end of every tool turn; Undo lost | `ToolRow.tsx`, `blocks.ts` |
| 9 | 3.2 Sources slip | Needs one snapshot first | `page`, selectors |
| 10 | 3.7 Ctrl+Z | A silent failure path, and a tester artefact | `page-scripts.ts`, `Sidebar.tsx` |
| 11 | 3.10 Caller tabs | Testers only, but it costs every retest | `agent-tabs.ts` |
| 12 | Section 2, in its own order (2.2) | Cold load and long chats | `ui` |

Work it by codebase so each part builds and tests once:

1. **Rust:** 3.5, 3.1 (server side), 3.3 (`tt` reader), 3.9 (failure timings in `client`).
2. **Comma and bridge:** 3.9, 3.8, 3.3 (counters, reset, with 2.3 item 7), 3.2, 3.7 (`pageKey`), 3.10, then reuse step
   1 (1.13).
3. **UI:** 3.1 (retry intent), 3.6, 3.4, 3.7 (undo error), then section 2.
4. **Rust again:** reuse steps 2 and 3.
5. **One live retest**, at most 12 Gemini prompts: the six of 1.12; two pictures (3.8); one web search with a snapshot
   (3.2); one long code answer for the streaming counters (3.3); two spare. Plus, with no prompts: start and stop a dev
   server and check the port (3.5), the process list in an open tab (3.6), Ctrl+Z after a trash by hand (3.7).

Shared traps:

- 3.1 and section 1 read the same log. Build 3.1 first, so a retried turn is one question when the thread ledger is
  first written.
- 3.3 and 2.3 item 7 change the same partial message. Do them in one change, with both shapes accepted for a release.
- 3.8 and 3.9 both need the failure fields. Build those first; then one failing picture names its own cause.
- Nothing here raises a deadline or solves a CAPTCHA.
