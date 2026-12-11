# Durable tasks: long actions that outlive the page, and verified replies

Design only. No source was changed. UI tokens and status language come from `ui-spec.md`.

Two complaints:

1. "Suggest a reply stops working if I switch to another tab or page."
2. "My reply was sent through Reply on X and Asterick never confirmed it."

And one question: "For overall architecture, let's have BullMQ?"

## Contents

1. [Facts this rests on](#1-facts-this-rests-on)
2. [BullMQ, apalis or our own](#2-bullmq-apalis-or-our-own)
3. [The task system](#3-the-task-system)
4. [Reply verification](#4-reply-verification)
5. [Loops and tasks](#5-loops-and-tasks)
6. [Conversion order](#6-conversion-order)
7. [Build list](#7-build-list)
8. [Decisions for the user](#8-decisions-for-the-user)

## 1. Facts this rests on

Read from the code on 2026-12-11. Nothing here was run against the live server.

- **The work lives in the request.** `replies.rs::suggest` awaits `reply::suggest_for_candidate` inside the handler. When the connection closes, axum drops the handler's future: the X read, the web search and the generation stop where they are, and the gate slot is released (`gate.rs`: "a disconnected client cannot block it").
- **The result lives in the response.** `FreshPosts.tsx` and `Replies.tsx` keep the suggestions in `useMutation` state. Leaving the page unmounts the component, so even a request that finished is lost. `reply_suggestions` stores the kept texts, but no route reads them back and the rejected ones with their reasons are stored nowhere.
- The same shape, handler awaits and response carries the result: `replies.rs::quote`, `routes.rs::engine_next`, `engine_story`, `engine_quote`, `suggest_replies`, `refresh_my_posts`.
- **Learn now is already right.** `LearningSync::start` spawns the run, returns 202, keeps status in `learning_syncs` and announces changes on `/api/events`. `close_open_syncs` fails the runs a restart cut off. It is the pattern to generalise, but it is built for one kind.
- **Post verification is already durable.** `post_attempts` holds the schedule (`next_check_at`), `scheduler::verify_loop` wakes every 5 s, and `checker::check_due` makes one read per page for everything due. It survives restarts because the state is in the table.
- **A reply sent from a suggestion opens no attempt.** `replies.rs::compose` calls `publish::compose_reply` and returns. `post_attempts.draft_id` is `NOT NULL REFERENCES drafts`, and a suggested reply has no draft. What exists today for replies:
  - `store/xlab.rs::link_replies` sets `posts.reply_to_id` from adjacency on `/with_replies` and ties a `reply_suggestions` row to the post when the first 40 characters are equal.
  - `fresh_posts` hides a candidate once an own post with `reply_to_id` equal to it is stored.
  - Both happen only when the profile is next read: the six-hourly `own_posts_loop`, or a manual refresh. So the reply is confirmed up to 6 hours late, without a word in the UI, and not at all if the user edited the first 40 characters.
- `reply_candidates.state` allows `open`, `suggested`, `quoted`, `dismissed`. There is no `replied`.
- **`/api/jobs/{*path}` is taken.** It proxies to the job engine, where "job" means a job posting. `GET /api/jobs/{id}` cannot be added without shadowing it. This design says **task** for a unit of background work: table `tasks`, routes `/api/tasks`. "Job" keeps its one meaning.
- **A publish can lose its attempt.** `publish_draft` awaits Comma (`CALL_TIMEOUT` is 160 s) and opens the attempt after. A connection dropped in between leaves the composer open on X and nothing looking for the post.
- **A chat run stops when its listener leaves.** `agent.rs::emit` returns `Disconnected` when the SSE receiver is gone, and the run ends. Messages already produced are in the log.
- Next free migration number: `0018`. The bundled SQLite in `rusqlite 0.32` supports `RETURNING` and partial unique indexes (0014 already uses one).

## 2. BullMQ, apalis or our own

**Verdict: no BullMQ. A `tasks` table in the SQLite database Asterick already has, and about 400 lines of Rust.**

What the user wants from BullMQ is real: work that survives the page and the process, no double runs, retries, progress, a place to see what is running. All of it is kept. The broker is not.

| | BullMQ | apalis (SQLite) | Own table |
|---|---|---|---|
| New processes | Redis, always on. Redis has no native Windows build, so WSL2, Docker or Memurai on a laptop where RAM pressure already kills the model | none | none |
| Where the workers run | Node. The work is Rust functions holding `Store`, `GatedModel` and `BridgeClient`. Either they are rewritten in Node, or a Node worker calls back into Rust over HTTP, which is the request-bound call we are removing | Rust | Rust |
| Database | Redis beside SQLite. "Task done" and "suggestions saved" become two writes in two systems | built on `sqlx`, which brings a second connection pool to a file that has one writer by construction (`store/mod.rs`), and a second SQLite binding to link beside `rusqlite` | the same connection; the result and `done` commit in one transaction |
| Concurrency | its own limiter, blind to GPU temperature, lanes and the 90 s chat hold | its own worker pool, same problem | defers to the gate, which stays the only arbiter of the GPU |
| X reads | a rate limiter that would duplicate the ledger | none | `BridgeClient` already spaces and budgets every read |
| What we still write | every handler, the owner links, SSE events, the UI | dedupe keys, owner links, lanes, cancellation, SSE events, the UI | the claim query, the runner, recovery: the small part |

- **Scale.** One user, one GPU slot, at most 85 X reads a day, a handful of tasks an hour. Throughput is not the problem. The bug is where the work and the result live, and that is fixed by a spawned task and a row.
- **apalis** was judged from its documentation, not run. It would save the claim query and the retry counter, and cost the single-writer guarantee. Not worth it.
- **Revisit if** work must run on a second machine. That is the one thing a table in a local file cannot do.

## 3. The task system

### Shape

```mermaid
flowchart LR
  UI["UI button"] -- "POST, returns 202 and the task" --> Route
  Loop["Timer loops"] --> Enq
  Route --> Enq["Store::enqueue<br/>dedupe on key"]
  Enq --> T[("tasks")]
  T --> Runner["Runner: 3 workers<br/>user, background, io"]
  Runner --> H["Handler for the kind"]
  H --> Gate["GPU gate"]
  H --> Bridge["BridgeClient<br/>X read ledger"]
  H -- "result + done, one transaction" --> T
  T -- "task events" --> SSE["/api/events"]
  SSE --> UI
```

### Migration `0018_tasks.sql`

```sql
CREATE TABLE tasks (
    id           INTEGER PRIMARY KEY,
    kind         TEXT    NOT NULL,              -- 'reply.suggest', see the table of kinds
    title        TEXT    NOT NULL,              -- "Suggesting replies to @handle": the gate label and the UI line
    payload      TEXT    NOT NULL,              -- JSON, the handler's input
    owner        TEXT,                          -- 'candidate:<post id>' | 'story:<id>' | 'url:<status id>' | 'draft:<id>'
    dedupe_key   TEXT,
    lane         TEXT    NOT NULL CHECK (lane IN ('user', 'background')),
    pool         TEXT    NOT NULL CHECK (pool IN ('user', 'background', 'io')),
    state        TEXT    NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    progress     TEXT,                          -- one short line, set at stage boundaries
    result       TEXT,                          -- JSON, what the old response body carried
    error        TEXT,
    attempts     INTEGER NOT NULL DEFAULT 0,    -- counted when a worker claims the task
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after    TEXT    NOT NULL,              -- now, or later after a backoff or a restart
    created_at   TEXT    NOT NULL,
    started_at   TEXT,
    finished_at  TEXT
);
-- Pressing twice runs once.
CREATE UNIQUE INDEX tasks_open ON tasks (dedupe_key)
    WHERE dedupe_key IS NOT NULL AND state IN ('queued', 'running');
CREATE INDEX tasks_due   ON tasks (pool, state, run_after);
CREATE INDEX tasks_owner ON tasks (owner, id);
```

### Kinds

| Kind | Replaces | Pool | Owner | Dedupe key | Tries | Running at boot | Cancel while running |
|---|---|---|---|---|---|---|---|
| `reply.suggest` | `candidates/{id}/suggest` | lane | `candidate:<id>` | same as owner | 3 | re-queue | yes |
| `reply.suggest_url` | `/api/replies/suggest` | lane | `url:<status id>` | same as owner | 3 | re-queue | yes |
| `reply.quote` | `candidates/{id}/quote` | lane | `candidate:<id>` | `quote:<id>` | 1 | fail | yes |
| `engine.story` | `engine/stories/{id}` | lane | `story:<id>` | same as owner | 1 | fail | yes |
| `engine.quote` | `engine/stories/{id}/quote` | lane | `story:<id>` | same as owner | 1 | fail | yes |
| `engine.next` | `engine/next`, `engine_loop` | lane | none | `engine.next` | 1 | fail | yes |
| `engine.episode` | `backlog_loop` | lane | `story:<id>` | `engine.episode` | 1 | fail | yes |
| `learning.sync` | `LearningSync::start` | lane | none | `learning.sync` | 1 | fail | yes |
| `x.refresh_own` | `me/refresh`, `own_posts_loop` | io | none | `x.refresh_own` | 2 | re-queue | yes |
| `reply.compose` | `/api/replies/compose` | io | `candidate:<id>` | `compose:<id>` | 1 | fail | no |
| `draft.publish` | `drafts/{id}/publish` | io | `draft:<id>` | same as owner | 1 | fail | no |
| `media.render` (Vider, later) | none yet | io | `draft:<id>` | spec hash | 2 | re-queue | yes |

- "lane" in the Pool column means the pool is the task's lane: `user` or `background`.
- **Why the engine kinds are not retried.** `pipeline::draft_story` marks the story processed and stores drafts part-way through. A blind re-run of `engine.next` would pick a different story; a re-run of `engine.story` could store a second set of drafts. After a restart they fail with "Asterick stopped during this. Press it again." The scheduled ones simply come round at the next tick.
- **Why `reply.suggest` is retry-safe.** Its only writes are the last step. The cost of a re-run is one X read and one generation.
- **Why compose and publish are never repeated.** Opening X's composer twice writes the text twice.

### Enqueue and dedupe

`Store::enqueue(NewTask) -> (Task, deduped: bool)`, one transaction:

1. `INSERT ... ON CONFLICT DO NOTHING` against `tasks_open`.
2. On conflict, return the open task. If it is `queued` on the background lane and the new request is the user's, move it to the user lane and pool: the user pressing Draft next gets the scheduled one sooner, not a second one.
3. Wake the pool's worker (`Notify`), publish a task event.

Routes return `202 { task, deduped }`. They validate first, so "that post is no longer in the list" is still a 4xx and never a failed task.

### Workers, the gate and the ledger

Three workers, each running one task at a time:

| Worker | Takes | Why |
|---|---|---|
| `user` | model tasks on the user lane | A button press starts its reads at once and never waits behind scheduled work |
| `background` | model tasks on the background lane | One scheduled generation pipeline at a time, as today |
| `io` | tasks that never call the model | A profile refresh waits 32 s between its two reads; a render takes a minute. Neither may hold up a suggestion |

- **The gate stays the only arbiter of the GPU.** A handler gets `ctx.model()`, which is `Labelled::new(model, lane, title)`. A user task and a background task can both be `running`; the gate lets the user one generate first, holds background work 90 s after a chat reply, and applies the temperature pause. The runner adds no rule about the GPU.
- **The ledger stays the only arbiter of X.** `ctx.bridge()` is the `asterick` client with `XRead::by_user` for user tasks, and `asterick-auto` with `XRead::scheduled` for background ones. Spacing, the 85 and 70 a day limits and the wall pauses apply unchanged.
- **Claim**, one statement: `UPDATE tasks SET state = 'running', started_at = ?, attempts = attempts + 1 WHERE id = (SELECT id FROM tasks WHERE pool = ? AND state = 'queued' AND run_after <= ? ORDER BY id LIMIT 1) RETURNING ...`. A worker sleeps on its `Notify` with a 5 s tick for `run_after`.
- **Progress.** `ctx.progress("Reading the thread")` writes the line and publishes an event. Handlers call it at stage boundaries only: "Reading the thread", "Searching for context", "Writing", "Checking the options". While a task waits at the gate, the UI finds the gate entry with the task's title and shows "Waiting behind Chat reply" or "Cooling", the way `learning_sync::review_state` does now.
- **Finish.** `Store::finish_task(id, result, write)` runs the handler's last domain write and `state = 'done'` in one transaction. For `reply.suggest` that write is the `reply_suggestions` rows and the candidate's `suggested` state. A crash cannot leave the rows saved and the task re-queued.
- **Where it lives.** `crates/core/src/tasks.rs` (runner, `Handler` trait, `TaskCtx`), `store/tasks.rs`. An ability registers its handlers through a new `Ability::tasks(&self, harness)`, next to `tools` and `loops`. Routes enqueue; they never run work.

```rust
#[async_trait]
pub trait Handler: Send + Sync {
    fn spec(&self) -> Spec;   // pool, max_attempts, on_restart, cancellable
    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError>;
}
pub enum TaskError { Retry(String), Fatal(String) }
```

### Restarts

`tasks::recover(&store)` runs once at boot, before the workers start. For every task still `running`:

- kind re-queues and `attempts < max_attempts`: `state = 'queued'`, `progress = NULL`, `run_after = now + 2 min` on the background lane (the delay `LearningSync` uses so a restart does not start generating), `now` on the user lane and `io`;
- otherwise: `state = 'failed'`, `error = 'Asterick stopped during this'`.

`queued` tasks need nothing. A kind with no registered handler (an ability switched off) fails with that reason.

### Cancellation

`POST /api/tasks/{id}/cancel`.

- `queued`: becomes `cancelled` in the same statement.
- `running` and cancellable: the runner holds a `Notify` per running task and runs the handler under `select!`. Cancelling drops the handler's future. That is already safe: a dropped gate slot leaves the queue or releases the model, and every store write is one transaction.
- `running` and not cancellable (`reply.compose`, `draft.publish`): 409. The composer is already opening.
- Not checked: that llama-server stops generating when the stream is dropped. Build step 2 checks it on the System screen.

### Retries

Only kinds with more than one try, and only when the handler returns `Retry`:

| Retry | Fatal |
|---|---|
| Comma not reachable (`BridgeError::Transport`) | Over the X read budget, or a wall: a retry only spends more reads |
| Model server refused the connection or answered 5xx (the watchdog restarts it) | The post is gone, private or no longer a candidate |
| "Too many X reads" (Comma's own spacing) | The model's output did not parse: `complete_json` and the pipeline already had their rounds |

Backoff: 30 s, then 2 min. The task goes back to `queued` with `run_after` set and `progress = "Trying again at 14:02"`. After the last try it is `failed` with the last error.

### Retention

In the daily `Store::prune`:

- `done` and `cancelled`: 14 days, the life of a candidate row (`CANDIDATES_KEPT`), so a stored suggestion never outlives its task or the reverse.
- `failed`: 30 days.
- `result` is cleared after 2 days for kinds whose result is also in domain tables (the engine kinds: their drafts are in `drafts`).

### API

| Route | Method | Purpose |
|---|---|---|
| `/api/tasks/{id}` | GET | One task: kind, title, owner, state, progress, result, error, attempts, times |
| `/api/tasks?kind=&state=&owner=&limit=` | GET | Newest first. `state=active` means queued or running |
| `/api/tasks/{id}/cancel` | POST | See above |
| the converted routes | POST | `202 { task, deduped }` instead of the result |

`/api/events` gains `{ "type": "task", "id", "kind", "title", "owner", "state", "progress" }` on every change, from a `broadcast` channel on `Store` like `feed` and `drafts`. The result is not in the event; the UI fetches it.

### Results attach to their owner

A task's `owner` is how a screen finds its work again without remembering an id.

- `FreshPost` gains `suggest: TaskView | null` and `quote: TaskView | null`: the newest task of each kind with `owner = 'candidate:<id>'`, joined in `fresh_posts`. `suggest.result` is the `Suggestions` body the route used to return, rejected options and reasons included.
- The Replies page lists the last 5 `reply.suggest_url` tasks, so a link pasted before lunch still shows its options.
- Story rows read `engine.story` and `engine.quote` by `owner = 'story:<id>'` for their spinner; the drafts themselves arrive through the existing `drafts` event.

### UI

- `serverEvents.ts`: a `task` event updates a small external store of active tasks (the pattern `useGate` uses) and, on `done` or `failed`, invalidates the queries for that kind (`reply.*` to `fresh-posts`, `engine.*` to `drafts` and `stories`, `x.refresh_own` to `my-posts`). On `EventSource` open or reconnect it refetches `/api/tasks?state=active`.
- `FreshRow`: the button's `loading` and the list come from `post.suggest`, not from mutation state. Under the button, one quiet line: the task's progress, or the gate line. A failed task shows its error and "Try again". A row with stored suggestions shows them on arrival.
- **"Working on…" in the shell.** A chip in the sidebar footer, hidden when nothing is active:
  - one active item: its title, "Suggesting replies to @karpathy";
  - several: "Working on 3";
  - click: a popover with each title, its progress line, and Cancel where allowed. A row links to its owner's screen.
  - Open post and reply attempts appear in the same list as "Checking X…", so the indicator covers everything Asterick is doing for the user.
  - A task that fails while its screen is closed raises one toast: title, error, a link to the owner.

## 4. Reply verification

A reply attempt is a `post_attempts` row without a draft. One table, one checker, one schedule (+20 s, +60 s, +3 min, +10 min tab-free; two tab reads when the fast path is missing; follow-up reads at +30 and +90 min after a match).

### Migration `0019_reply_attempts.sql`

SQLite cannot relax `NOT NULL` or a `CHECK` in place, so both tables are rebuilt (create, copy, drop, rename) in the migration's transaction.

- `post_attempts`:
  - `draft_id INTEGER REFERENCES drafts (id)`, now nullable;
  - new `suggestion_id INTEGER REFERENCES reply_suggestions (id)`, the option the user picked, when known;
  - `CHECK (draft_id IS NOT NULL OR (mode = 'reply' AND target_id IS NOT NULL))`;
  - the open index `post_attempts_open` keeps `draft_id` and gains a twin: `UNIQUE (target_id) WHERE draft_id IS NULL AND state IN ('watching', 'unseen')`. One open reply attempt per parent post.
- `reply_candidates.state` gains `'replied'`.

### Flow

```mermaid
sequenceDiagram
  participant UI
  participant S as Asterick
  participant C as Comma
  participant X
  UI->>S: POST /api/replies/compose {post_id, text, suggestion_id}
  S-->>UI: 202, task reply.compose
  S->>C: x_compose (reply, in_reply_to)
  S->>S: open_reply_attempt, started_at = now
  S-->>UI: task done, {opened | intent_url}, attempt
  Note over UI: "Checking X…" on the candidate row
  UI->>X: user presses Post
  loop +20 s, +60 s, +3 min, +10 min
    S->>C: read /with_replies, fast_only
    S->>S: record page, link replies, settle
  end
  S-->>UI: drafts event: reply is on X
```

- `Store::open_reply_attempt(parent, text, suggestion_id, now)` cancels an earlier open attempt for the same parent, as `open_in` does for a draft.
- The attempt is opened even when Comma could not open the composer and the UI falls back to the intent link: the user still posts from it.
- `Claim.draft_id` becomes `owner: Owner::Draft(DraftId) | Owner::Reply { parent }`. `check_due`, `settle`, `next` and `page_of` need no other change: `PublishMode::Reply` already reads `/with_replies`, and one read serves draft replies and suggested replies together.

### Matching rule for a reply

Candidates are the user's own non-repost posts made after `started_at - 2 min` that no draft and no other attempt has taken (`own_candidates` gains the second exclusion). Then, in `verify.rs`, for a claim with `mode = reply`:

1. **A reply to another post is never the match.** Drop every candidate whose `reply_to_id` is set and differs from the target. Short replies ("great point") repeat across threads; text alone must not cross them.
2. **`reply_to_id` equals the target:**
   - `sim ≥ 0.50`: confirmed. This is the existing `STRUCTURED` rule; replies are edited in the composer more than posts are.
   - `sim < 0.50`: possible. The row asks "You replied to @handle with different words. Is this it?"
   - two candidates on the same target within `LEAD` (0.15): possible, as today.
3. **`reply_to_id` unknown** (the parent was not above it on the page): the text rules alone, as for a post: `sim ≥ 0.80`, or `kept ≥ 0.90`, or `shown ≥ 0.90`, with the `LEAD` guard.

Independently of the attempt: any stored own reply to the target marks the candidate `replied`. That is a fact about X, whatever the text.

### On a match

In `finish`, for a reply owner, in one transaction:

- the attempt: `matched`, `post_id`, `similarity`, `next_check_at = now + 30 min` (the follow-up reads that give the reply's view curve its early points; after them the six-hourly read carries on);
- `reply_suggestions.post_id` for `suggestion_id`. The 40-character rule in `link_replies` stays for replies written outside Asterick;
- `reply_candidates.state = 'replied'`;
- a `performance` feed item and the `drafts` event, as `settled` does now;
- no `draft_events` row: there is no draft, and learning reads replies through `reply_examples`.

### What the UI shows

On the candidate row, from a new `FreshPost.reply` (the open or newest attempt for that parent):

| Stage | Row | Actions |
|---|---|---|
| composing | "Opening X…" | none |
| posting | "Checking X…" and the time of the next look | I posted it, Didn't post |
| possible | the found reply's text and link | Yes, No |
| unseen | "Not found on X yet." The error, when there is one: signed out, Comma not connected | Check again, I posted it, Didn't post |
| posted | leaves Fresh posts; toast "Your reply to @handle is on X"; it is in Performance and counts in the Authors panel | none |

Routes, mirroring the draft ones: `POST /api/replies/attempts/{id}/verify`, `/posted` (optional link), `/not-posted` (cancels; the candidate returns to `suggested`).

`fresh_posts` keeps a candidate with an open attempt on the list after its 2 hours are up, until the attempt settles.

## 5. Loops and tasks

The rule: **a loop decides when; a task does work the user can also ask for, or that uses the model.** A loop that enqueues gets dedupe against the button, a visible status and restart handling for free.

| Loop | After | Why |
|---|---|---|
| `engine_loop` | stays as the timer; enqueues `engine.next` on the background lane | The button and the timer can no longer draft the same story twice |
| `backlog_loop` | stays as the timer; enqueues `engine.episode` | Same |
| `LearningSync::run_schedule` | stays as the timer; `start` enqueues `learning.sync` | The `busy` mutex becomes the dedupe key. `learning_syncs` stays as the run history; `SyncStatus` is unchanged for the UI |
| `own_posts_loop` | stays as the timer; enqueues `x.refresh_own` | The Refresh button during a scheduled read no longer reads twice |
| `verify_loop` | stays a loop | `post_attempts` is already a durable queue with its own clock; one read serves many attempts |
| `reply_loop` | stays a loop | One short read a tick; its state is `niche_authors.next_read_at` and the wall pauses |
| `ingest_loop` | stays a loop | Per-source timers and short fetches; nobody waits on one |
| `projects_loop`, GPU watcher, daily prune | stay loops | Milliseconds of local work |

The engine loop's "skip the first tick" is kept; a re-queued background task also waits 2 minutes after boot.

## 6. Conversion order

1. Suggest a reply (`reply.suggest`), then the pasted-link form (`reply.suggest_url`).
2. Draft a quote (`reply.quote`).
3. Engine: `engine.next`, `engine.story`, `engine.quote`; then `engine_loop` and `backlog_loop` enqueue.
4. Replies: `reply.compose`, reply attempts, the matching rule, the candidate row.
5. Learn now (`learning.sync`).

Other long handlers found, in the order worth doing:

| Handler | Problem | Do |
|---|---|---|
| `publish_draft` | Awaits Comma, then opens the attempt. A dropped connection leaves a composer open and no attempt | `draft.publish`, with step 4 |
| `refresh_my_posts` | Two X reads at least 32 s apart inside the request | `x.refresh_own`, with step 5 |
| `send_message` (chat) | `emit` ends the run when the listener leaves | Make `emit` ignore a closed channel so the run finishes into the log; show it in "Working on…". Not a stored task: its deltas are the log. Own step, last |
| `verify_draft?dry_run=true` | One X read in the request | Leave. A developer tool that must answer in the response |
| `refresh_project` | A local `git log` | Leave |

## 7. Build list

Each step ends with a check that can be run. Steps 1 and 2 change no UI.

**1. Storage.** Migration 0018; `store/tasks.rs`: `enqueue`, `claim`, `set_progress`, `finish_task`, `fail_task`, `retry_task`, `cancel_task`, `task`, `tasks`, `recover_tasks`; the `task` broadcast; pruning.
- Accept: store tests. Two `enqueue` calls with one key return the same id and `deduped` on the second. A user enqueue onto a queued background task moves it to the user lane. `claim` takes tasks in id order per pool and skips a future `run_after`. A finished task frees its key. `cancel_task` on a queued task wins against a later `claim`.

**2. Runner.** `core/src/tasks.rs`: `Handler`, `Spec`, `TaskCtx`, three workers, retry and backoff, cancel under `select!`, `recover`; `Ability::tasks`; `GET /api/tasks`, `GET /api/tasks/{id}`, `POST /api/tasks/{id}/cancel`; the `task` SSE event.
- Accept: with paused time and a scripted handler: `Retry` twice then success ends `done` with `attempts = 3` and waits of 30 s and 2 min; `Fatal` ends `failed` at once; a third `Retry` ends `failed`. Cancelling a running task drops its future (a drop guard in the handler fires) and ends `cancelled`. A user task and a background task run together while a second user task waits.
- Accept, by hand: cancel a running suggestion; the System screen shows the model slot idle within a few seconds. Correct the "not checked" line in part 3.

**3. Suggest a reply as a task.** `reply.suggest` and `reply.suggest_url` handlers; both routes return 202; `fresh_posts` joins `suggest`; `FreshPosts.tsx` and `Replies.tsx` render from the task; `serverEvents.ts` handles `task`.
- Accept: **test A** below.
- Accept, by hand: press Suggest a reply, go to the Queue, come back after the gate has cleared: the options are on the row. Press Suggest twice quickly: one entry at the gate.

**4. Restart.**
- Accept: **test B** below.

**5. "Working on…".** The chip, the popover, Cancel, the failure toast.
- Accept: a headless screenshot of the shell with no active task (no chip), one (its title) and three ("Working on 3"); the popover lists titles and progress lines.

**6. Quote and engine.** `reply.quote`, `engine.next`, `engine.story`, `engine.quote`, `engine.episode`; `engine_loop` and `backlog_loop` enqueue; `DraftNextButton` and the story rows read tasks.
- Accept: a test where the loop's tick and the route enqueue `engine.next` together runs the pipeline once (a counting model). A task `running` at `recover` for these kinds ends `failed` and the pipeline is not called again.

**7. Reply attempts.** Migration 0019; `Owner`; `open_reply_attempt`; the reply branch of `finish`; `own_candidates` excludes posts other attempts took; the reply rule in `verify.rs`; `reply.compose` and `draft.publish` handlers; the three attempt routes; `FreshPost.reply`.
- Accept: **test C** below.
- Accept: matcher unit tests: the same text under another parent is no match; `sim = 0.55` on the target is confirmed; `sim = 0.30` on the target is possible; unknown parent with `sim = 0.85` is confirmed and with `sim = 0.60` is possible.
- Accept: migration test: a database at version 17 with attempts in each state has the same rows after 0019, and the open index still refuses a second open attempt for one draft.
- Accept: a `draft.publish` task whose composer call is slow still opens its attempt after the client has gone.

**8. Reply row UI.** The stages in part 4, the toast, check on tab focus (reuse `useCheckOnFocus`).
- Accept: with the attempt forced to each stage in turn, a headless screenshot of `/x/replies` shows the row and actions from the table.

**9. Learn now and Refresh.** `learning.sync` and `x.refresh_own`; `LearningSync` keeps its status and history and loses `busy`.
- Accept: the existing `learning_sync` tests pass unchanged in meaning: a second start while one runs starts nothing; a manual run behind other work says what it waits for. A Refresh pressed during a scheduled read makes two reads in total (the two pages), not four.

**10. Chat run survives its listener.** `emit` ignores a closed channel.
- Accept: a test that drops the receiver after the first delta; the assistant message is in the session log when the model finishes.

### Test A: suggest finishes and is visible after the client disconnects mid-run

`crates/server` integration test; the first one that builds the router, so it adds a small `test_app()` helper (in-memory store, scripted model, a Comma stub on `wiremock` as `reply.rs` tests use).

1. Seed a candidate `P` by `@big` with 2 replies (no thread read).
2. The scripted model blocks on a `Notify` before its first event.
3. Serve the router on `127.0.0.1:0`. `POST /api/replies/candidates/P/suggest` with `reqwest`. Assert 202 and a task id.
4. Drop the client. Open no event stream. Nothing is connected to the server.
5. Release the model.
6. Wait, with a bound, until the task is `done`.
7. With a new client: `GET /api/replies/candidates` shows `P` with `suggest.state = "done"` and the reply text in `suggest.result.replies`. `reply_suggestions` has exactly the kept rows. The candidate's state is `suggested`.
8. Press again while a second run is blocked: the same task id, `deduped: true`, and the model was called once for it.

### Test B: a restart re-queues work

`crates/core` test with a database file in a temp directory.

1. Enqueue `reply.suggest` for `P`. Start a runner whose model never answers. Wait until the task is `running` with `attempts = 1`.
2. Abort the runner and drop the store: the process "died".
3. Open the store again at the same path. Run `tasks::recover`. Assert: `queued`, `attempts = 1`, `progress` null, `run_after` not in the future.
4. Start a runner with a model that answers. Assert: `done`, `attempts = 2`, one set of rows in `reply_suggestions`.
5. The other branch: a `reply.compose` task `running` at step 2 is `failed` with "Asterick stopped during this" after `recover`, and the scripted composer was called once in total.

### Test C: reply verification confirms

`crates/core` test beside the `checker.rs` tests, with their scripted `TimelineReader` and a walked clock.

1. Seed candidate `P` by `@big` and a saved suggestion `S`: "does it still fall over on arm64 builds?".
2. `open_reply_attempt(P, S.text, Some(S.id), t0)`.
3. The reader answers `/with_replies` with: `@big`'s post `P`, then the user's post `R` directly under it, "does it still fall over on arm64 builds? asking for a pi cluster"; and elsewhere on the page the user's reply `Q2` under another author's post, with exactly `S`'s text.
4. `check_due` at `t0 + 20 s`. Assert:
   - the attempt is `matched` with `post_id = R` and `similarity ≥ 0.50`; `Q2` was not chosen although its text is identical;
   - `posts.reply_to_id` of `R` is `P`;
   - `reply_suggestions.post_id` of `S` is `R`;
   - `reply_candidates.state` of `P` is `replied`, and `fresh_posts` no longer lists it;
   - `next_check_at` is 30 minutes on (views are being tracked) and a `performance` feed item exists;
   - one read was made, with purpose `verify`.
5. A second attempt on another candidate, with a reader that never shows the reply: after the four checks it is `unseen`, and the candidate is back in the list with "Not found on X yet."

## 8. Decisions for the user

1. **The name.** "Task" for background work, because `/api/jobs` and the word "job" belong to the Job Manager. Say so if "job" matters more than the clash; the routes would then need another prefix anyway.
2. **Engine tasks are not resumed after a restart.** They fail with "press it again". Making the pipeline resumable is a larger change and was left out.
3. **An edited reply under 0.50 similarity asks, it does not confirm.** The candidate is marked `replied` either way; only the link to the suggestion waits for a yes.
4. **Chat runs are kept alive but not stored as tasks.** If a chat reply should also survive a restart, that is a different design: the run would have to resume from the log.
