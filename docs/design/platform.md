# Asterick as a platform: what is shared, and how abilities and studios use it

Design only, written 2026-12-12. Nothing in the source was changed. It builds on `archive/architecture-review.md` (the rule and the target shape), `archive/durable-tasks.md` (tasks), `harness-core.md` (skills, abilities, projects), `archive/todo-providers.md` (the router) and Vider's `docs/architecture.md` (the engine and its CLI).

The user's ask: "This queue and whatever you think is common, like models, should be common in our Asterick project."

## Contents

1. [The rule](#1-the-rule)
2. [The platform services](#2-the-platform-services)
3. [What stays inside an ability](#3-what-stays-inside-an-ability)
4. [How a studio uses the platform: Vider](#4-how-a-studio-uses-the-platform-vider)
5. [How the job engine uses the platform](#5-how-the-job-engine-uses-the-platform)
6. [What is duplicated today](#6-what-is-duplicated-today)
7. [Migration plan](#7-migration-plan)
8. [Follow-ups for tonight's builders](#8-follow-ups-for-tonights-builders)
9. [Decisions for the user](#9-decisions-for-the-user)
10. [Not checked](#10-not-checked)

## 1. The rule

**If two users need it, or the laptop's safety or the user's privacy depends on it, it is platform and has one home in Asterick. Everything else stays in the ability that needs it.**

Three kinds of user reach the platform, each in one way:

| User | Examples | Reaches the platform through |
|---|---|---|
| Rust ability | X Manager | `Harness` (`crates/core/src/ability.rs`): plain fields, passed in |
| Sidecar | Job engine (TypeScript, :8787) | Loopback HTTP under `/api/…` on :8790 |
| Studio | Vider; later a video editor | Nothing. A studio is a pure engine that Asterick spawns. It never calls back |
| Connector (later) | Gmail | As a Rust ability: tools, a task kind, the router and the privacy filter |

**No new crates now.** The platform is a set of modules in `asterick-core` plus their routes in `asterick-server`. One import rule keeps it honest: *a platform module never imports an ability module* (`engine`, `xlab`, `tools/x_*`, `studio`). A test greps for it, the way Vider's purity test does. Split into an `asterick-platform` crate only when a second Rust ability brings its own tables; the rule makes that split mechanical.

## 2. The platform services

Each has one home. "Interface" is what a user of the service touches, nothing more.

| # | Service | Home | State today |
|---|---|---|---|
| 1 | Task queue | `core/src/tasks/`, `store/tasks.rs` | Built |
| 2 | Model router, gate, usage | `core/src/model/`, `core/src/providers/` | Gate built; router being built tonight |
| 3 | Privacy filter | `core/src/privacy.rs`, `providers/guard.rs` | Built for X; not reachable by the sidecar |
| 4 | Skills | `core/src/skills.rs` | Built; the job engine has a second reader |
| 5 | Events | `core/src/events.rs` (new, small) | Five channels merged by hand in `routes.rs` |
| 6 | Projects knowledge | `core/src/projects.rs`, `store/projects.rs` | Built |
| 7 | Media store | `core/src/media.rs` (new) | Does not exist |
| 8 | Machine guard: monitor, watchdog, model launcher | `server/src/system/` | Monitor in Rust; watchdog and launcher in the job engine |
| 9 | Browser (Comma) | `core/src/bridge.rs`; the hub is in the job engine | Works; hub is in the wrong process |
| 10 | Settings and secrets | `asterick.toml`, the `settings` table, env vars | Split across two processes |
| 11 | Access: loopback guard and phone pairing | `server/src/remote.rs` | Half in Rust, half in the job engine |

### 2.1 Task queue

```rust
// queue it
store.enqueue(NewTask::new("media.render", "Render a clip", lane, Pool::of(lane))
    .payload(json).owned_by("draft:42".into()).deduped_on("media:draft:42")).await

// run it: one handler per kind, returned from Ability::tasks()
trait Handler { fn spec(&self) -> Spec; async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError>; }
```

Routes: `GET /api/tasks`, `GET /api/tasks/{id}`, `POST /api/tasks/{id}/cancel`; changes go out on `/api/events`.

Users: every Rust ability and every studio. A kind is named `<owner>.<verb>` (`reply.suggest`, `media.render`, later `gmail.sync`).

One change: handlers for kinds that are not the X Manager's must not live in `tasks/handlers.rs` (847 lines, all X). `tasks/` keeps the runner; each ability and studio keeps its handlers next to its code and returns them from `Ability::tasks()`. Move the X handlers when that file is next open.

The job engine's `RunQueue` is **not** merged into it (section 3).

### 2.2 Model router, gate and usage

```rust
harness.model.chat(ChatRequest { messages, tools, max_tokens, json, lane, label, task })  // the router
harness.model.describe(&image, prompt)                                                      // vision
router.embed(text)
router.usage()                                                                              // for Settings
```

One `Arc<dyn ModelClient>` in `Harness` is the router. Behind it: the route for the request's `task`, the privacy rule (private kinds and private-marked text never leave), per-model limits, the GPU gate for the local hop, and one row in `provider_calls` per call. Keys are read from env vars by the server and nowhere else.

Users: X Manager (direct), Vider's scene writer (through `studio/vider.rs`), the job engine (through the HTTP door in section 5), Gmail later.

Two changes make it a platform service and not the X Manager's router:

- **`model::Task` is the X Manager's list** (`Chat, Post, Learn, Reply, Quote, Vision, Embed, Other`). Add the kinds other users need: `Scene` (public), `JobRead` (public: a job posting or a company page), `JobPrivate` (anything with the profile, résumé or a form). Unknown stays `Other`, which is private. The router never learns what an ability is; it only reads `task.is_public()` and the route table in `asterick.toml`.
- **Rename it `Purpose`.** There are now two unrelated `Task` types: the queue row (`store::tasks::Task`) and "what a model call is for" (`model::Task`). `media.render` will hold both in one function. A rename is ten minutes today and a day later.

### 2.3 Privacy filter

```rust
privacy::violation(text, &never) -> Option<String>   // a never-mention term or a leaked secret, else None
privacy::scrub(text) -> String                        // remove secrets from text that will be stored or shown
guard::private(text) / guard::for_cloud(...)          // used by the router only
```

HTTP, for the sidecar: `POST /api/privacy/check { text } -> { ok, term? }`.

Rule: **every text that leaves the machine through a human-facing surface is checked once, at the last step before it leaves.** Today that is drafts and replies. It becomes also: every string in a Vider scene before render (text burned into pixels cannot be filtered afterwards), cover letters and form answers in the job engine, and Gmail drafts.

One move: the never-mention list is loaded in `store/projects.rs` because it shipped with projects. It is not project data. Move its queries to `store/privacy.rs`; the table stays.

### 2.4 Skills

```rust
skills.index(Some("jobs")) -> String        // the lines that go in a prompt
skills.read(name, file) -> Result<String>   // the read_skill tool
```

HTTP: `GET /api/skills?ability=`, `GET /api/skills/{name}` (exist).

One library, many roots: `skills/` plus one root per ability from its `Manifest`. Files stay where they are (`jobs/skills/*.md` is the Job Manager's root). Research-to-skill (`harness-core.md` section 5) is platform and writes to the root of the ability that asked. Vider's prompt card is **not** a skill: it is versioned with the engine and comes from `vider card`.

### 2.5 Events

```rust
events.send("media", json!({ "owner": "draft:42" }))   // type + data
events.subscribe()
```

One broadcast channel in `core/src/events.rs` replaces the five that `routes.rs` merges by hand (`feed`, `drafts`, `tasks` from the store, `learning` and `gate` from watches). The wire format on `GET /api/events` does not change, so the UI does not change. A new user adds a type string, not a channel and a merge arm.

The sidecar may post coarse notices: `POST /api/events { type: "jobs.run", … }`, loopback only. The per-run stream with replay (`/v1/runs/{id}/events`) stays in the job engine; it is a different thing.

### 2.6 Projects knowledge

`core/src/projects.rs`, `store/projects.rs`, the `projects` tools, the now-building note. Routes exist (`/api/projects`, `/api/now-building`). Users: build in public today; the Job Manager (answers and cover letters may cite a project, read over HTTP); Vider's fact check. No interface change.

### 2.7 Media store (new)

Rendered and attached files, with one row each, so the Queue can preview them and Comma can upload them.

```rust
media.put_file(tmp_path, NewMedia { owner, made_by, spec, sheet }) -> Media   // hashes, renames into the store
media.path(name) -> Option<PathBuf>                                           // only names the store made
media.for_owner("draft:42") -> Vec<Media>
media.remove(id)
```

```sql
-- next free migration number
CREATE TABLE media (
    id TEXT PRIMARY KEY,          -- first 16 hex of the file's SHA-256
    file TEXT NOT NULL,           -- <id>.gif | .mp4 | .png
    bytes INTEGER NOT NULL, width INTEGER, height INTEGER, duration REAL,
    owner TEXT,                   -- same form as tasks.owner: draft:42, session:7
    made_by TEXT NOT NULL,        -- vider, upload
    spec TEXT,                    -- what produced it (the scene JSON), so Edit and Try again work
    sheet TEXT,                   -- the contact sheet's file name, when there is one
    created_at TEXT NOT NULL
);
```

- Files live in `data/media/`. A name always matches `^[a-f0-9]{16}\.(gif|mp4|png)$`; `media.path` refuses anything else, so no route or tool can be made to serve or upload another file.
- Routes: `GET /api/media/{file}` (with `Range`, for MP4; a paired phone may read it), `GET /api/media?owner=`.
- Same bytes give the same id, so a deterministic re-render stores nothing new.
- Retention, in the daily prune: media of a rejected or deleted owner goes after 14 days; everything after 90; tune.
- Users: Vider now; the video editor; uploads the user drops on a draft; Gmail attachments later.

This replaces two lines of `archive/motion-engine.md` section 8: the job engine does not resolve media names and does not serve `/v1/media/file`. Asterick does both (section 4).

### 2.8 Machine guard

`server/src/system/` already holds the monitor and the one long-lived `nvidia-smi`. It gains the two things the job engine does today (`watchdog.ts`, `local-llm.ts`):

```rust
guard.pressure() -> watch::Receiver<Pressure>   // Ok | Warn | Danger, with a reason
launcher.start(preset) / launcher.stop()        // presets come from asterick.toml
```

Routes: `GET /api/system` (exists) gains `pressure`; `GET /api/model/presets`, `POST /api/model/start`, `POST /api/model/stop`. On `Danger` Asterick stops the model itself and tells the job engine to stop its runs with one POST. Every heavy user asks before it starts: the task runner, the Vider spawn, an apply run.

### 2.9 Browser (Comma)

`BridgeClient` is the interface and stays. The hub Comma dials is still in the job engine, so the X Manager needs the Job Manager's process. Move it only when something forces it (review change 5). Until then this is a known wrong home, not a duplicate. Web search and page reading ride on it and are platform by the same reasoning.

### 2.10 Settings and secrets

| Kind | Home | Written by |
|---|---|---|
| Machine and wiring: ports, paths, routes, limits, model presets | `asterick.toml` | The user, by hand. Read at start, never written by the app |
| What a Settings screen changes | The `settings` table (exists, `0013`) | Asterick |
| An ability's own knobs (`agent.maxSteps`, `email.*`, `search.searxngUrl`) | With the ability (`jobs/data/settings.json`) | The ability |
| Secrets | User env vars only | The user |

No `settings` trait. `store.setting(key)` / `store.set_setting(key, value)` with string keys prefixed by owner.

### 2.11 Access

Two different things share the word "auth":

- **The loopback guard**: `x-asterick: 1`, which stops another web page from calling a local API. One constant and one helper, used by every call between the three processes.
- **Phone pairing**: the `asterick_session` cookie. `remote.rs` decides what a phone may reach; the code, the list of phones and the tunnel process are still in the job engine's `remote.ts`. All of it belongs in `remote.rs`.

## 3. What stays inside an ability

| Thing | Stays in | Why |
|---|---|---|
| Drafting pipeline, reply loop, post checker, learning, the X read ledger | X Manager | Only it reads and writes X |
| Discovery, ATS adapters, board cache, the browser agent and its tool loop, form filling, the vault of saved logins, `store.json` | Job engine | Only the Job Manager needs them. About 9,000 lines of working TypeScript |
| `RunQueue` and run interactions (approval, question, secret, human) | Job engine | A run pauses for the user, which a task does not. Its queue is 53 lines. The platform shows runs through a `jobs.run` event, it does not run them |
| The scene language, compiler, validator, renderer, the prompt card | Vider | A studio is an engine |
| The scene-writing prompt loop, the fact check, when to make a clip | Asterick (`core/src/studio/vider.rs`) | It needs the router, the filter and the draft |
| Each user's own prompts and per-call parameters (temperature, max tokens) | The caller | The router picks who answers, not how the question is asked |

## 4. How a studio uses the platform: Vider

Vider's side of the contract is its `docs/architecture.md` section 9 and is not changed here: one binary, one line of JSON out, exit codes 0, 1 and 2. This section is Asterick's side.

### The contract

1. **Asterick owns the agent, every model call and every key. Vider is a pure engine.** The `vider` binary reads no API key, opens no outbound connection and never calls Asterick. Its inputs are a scene and flags; its outputs are files and one JSON line. `vider serve` binds 127.0.0.1 only.
2. **Asterick spawns, never links.** A crash or a memory spike stays in the child. `[studios.vider] exe = "…"`; absent means the studio is off and `media.render` is not registered.
3. **Vider writes where it is told.** Asterick passes `--out data/media/tmp/<task id>.gif --sheet …png`. The engine knows nothing about the media store.
4. **Version check.** At start Asterick runs `vider card --tier small` and `vider schema` once and caches them. If either fails, the studio is off with a reason in `/api/status`.

### A render is a task

Kind `media.render`. Owner `draft:<id>` (or `session:<id>` from chat). Deduped on `media:<owner>`. Cancellable; not re-queued on restart (it fails with "press it again", like the drafting pipeline). Its pool follows its lane, because it calls the model.

```mermaid
sequenceDiagram
  participant T as media.render (studio/vider.rs)
  participant R as Model router
  participant P as Privacy filter
  participant V as vider.exe
  participant M as Media store
  T->>R: write a scene (purpose: scene, with the cached card)
  R-->>T: scene JSON
  T->>P: every text in the scene; numbers and names against the post
  T->>V: vider check --scene -
  V-->>T: exit 1 + issues
  T->>R: repair (at most 2)
  T->>V: vider render --scene - --out tmp.gif --sheet tmp.png
  V-->>T: exit 0 + one JSON line
  T->>R: describe the sheet (purpose: vision), one repair at most
  T->>M: put_file(tmp.gif, owner, spec = the scene)
  T-->>T: Done: attach media id to the draft, event "media"
```

- One function, `studio::vider::produce(harness, request) -> Result<Media, …>`, holds this loop. The task handler calls it. The chat tools `render_scene` and `render_media` call the same function, so there is one loop, not two.
- **Routes for the two purposes** go in `asterick.toml` with the rest: `scene = ["gemini:gemini-3.5-flash", "local", "groq:openai/gpt-oss-120b"]`, `vision` as today. A scene request contains the draft's text and the card, nothing marked private; a never-mention hit keeps it on the local model, as for replies.
- **One render at a time**, a semaphore of 1 in `studio/vider.rs`, and none while `guard.pressure()` is not `Ok` (the task retries). A render is CPU work next to a GPU model on a laptop that has cut its own power under combined load.
- **Exit 2** (engine failure): log it, no media, never retry. The draft stays text-only.

### Preview and upload

- **Queue.** `DraftCard` reads `GET /api/media?owner=draft:<id>` and plays `GET /api/media/<file>`. The actions of `archive/motion-engine.md` section 8 stand: Remove, Try again (re-queue with the stored `spec`), Edit.
- **Comma.** `x_compose` gains `media_file`, a bare store name. First choice, CDP `DOM.setFileInputFiles`: Asterick resolves the name with `media.path` and sends the absolute path; the compose rule in Comma accepts only a path whose file name matches the store's pattern inside the media folder. Second choice, `DataTransfer`: Comma fetches `http://127.0.0.1:8790/api/media/<file>` itself. Either way the job engine only relays the tool call.
- Publish refuses a clip whose stored `spec` no longer matches the draft's.

### The next studio

A video editor repeats the pattern and adds nothing to the platform: `[studios.<name>] exe`, one file `studio/<name>.rs` with a `produce` function, one task kind, files into the media store.

## 5. How the job engine uses the platform

Today `packages/ai/src/router.ts` (231 lines) holds its own Groq key path, its own Groq-or-local modes and fallback, and calls llama-server directly, outside the gate. `registry.ts` pins a Groq model per role.

### One door

Asterick serves an OpenAI-compatible endpoint. The job engine's only model base URL becomes `http://127.0.0.1:8790/api/model/v1`.

```
POST /api/model/v1/chat/completions
  x-asterick: 1
  x-asterick-purpose: job_private | job_read | vision | …     (missing = other = private)
  x-asterick-lane: background | user                          (default background)
  x-asterick-label: Job run: Acme                             (shown in the gate queue)
  body: an ordinary OpenAI chat request; "model" is ignored

  → the provider's answer, streamed through unchanged
  → response header  x-asterick-served-by: groq/openai/gpt-oss-120b

GET /api/model/v1/info  → { model, context, vision }   the local model, for context fitting
```

Loopback only: `remote.rs` already refuses anything outside the phone's allow list.

### It is a pass-through, on purpose

The route does not translate the request into `ChatRequest` and back. The browser agent sends screenshots, tool calls and llama.cpp extras (`chat_template_kwargs`, `cache_prompt`); a translation layer would lose some and double the model types. Instead the router gains one method next to `chat`:

```rust
router.forward(purpose, lane, label, body: serde_json::Value) -> Result<Forwarded, ModelError>
// Forwarded { served_by, status, stream of bytes }
```

It does what `chat` does, on a raw body: pick the route for the purpose; skip cloud hops for a private purpose; check the message texts against the never-mention list before a cloud hop; check the limits; take the gate slot for the local hop; set `model` to the hop's; forward; fall through on 429, 5xx, timeout or local down; read `usage` from the last chunk and write the `provider_calls` row. Hops must speak the OpenAI wire format: llama-server and Groq do; Gemini through its OpenAI-compatible endpoint (to verify before a job route names Gemini).

### What changes in the job engine

| File | Change |
|---|---|
| `packages/ai/src/router.ts` | `ModelRouter` keeps `forRole`, `chat`, `json` and context fitting. It loses both clients, the four modes, `routing`, `groqBlockedUntil`, `shouldFallThrough` and `probeLocal` (replaced by `GET …/info`). About 230 lines become about 80 |
| `packages/ai/src/registry.ts` | Keeps each role's parameters. Loses the model ids; gains `purpose` per role (table below) |
| `packages/ai/src/groq.ts` | Stays as the HTTP client (retries, streaming, abort). One base URL. Its in-memory `usage` counter goes; the tracker is `provider_calls` |
| `apps/api/src/settings.ts`, `data/settings.json` | The whole `llm` block goes. `search`, `email`, `agent` stay |
| `/v1/llm/status` | Answers from `GET /api/providers/usage` or is removed with its caller |

| Role | Purpose | May leave the machine |
|---|---|---|
| `jd_normalize`, `web_research` | `job_read` | Yes: a public posting or page |
| `match_score_rubric`, `resume_parse`, `answer_drafting`, `cover_letter`, `memory_summarize`, `chat` | `job_private` | No |
| `browser_agent`, `adapter_recovery` | `job_private` | No: the page holds the form with the user's details |

Routes in `asterick.toml`: `job_read = ["local", "groq:openai/gpt-oss-20b"]`, `job_private = ["local"]`.

**This is a behaviour change and needs the user's yes** (section 9, decision 1). Today the résumé, the profile and form screenshots go to Groq in the default `backup` mode. The rule in `archive/todo-providers.md` says they stay on GLM. Under the rule, apply runs are local-only and have no vision unless a local vision preset is loaded.

### What the user sees after

One gate queue with "Job run: Acme" in it; job runs pause for heat like everything else; one usage table that includes the job engine; one place for routes; no model settings in the Job Manager.

### Cost and risk

- Each process now needs the other to be useful (the engine for the hub, Asterick for models). Both already survive the other being down and say so. The loop closes when the hub moves to Rust.
- With `parallelRuns: 2`, two runs take turns on the one local slot. That is what llama-server's single slot does to them today; now it is visible.
- A streamed pass-through adds one loopback hop: negligible next to generation.

## 6. What is duplicated today

In the order to merge them. Effort: S is under half a day, M is one to two days, L is more.

| # | Duplicate | Where | Merge into | Effort |
|---|---|---|---|---|
| 1 | **Model routing, fallback, quota tracking and keys**, twice | Rust `providers/` (new) and `model/`; TS `router.ts`, `registry.ts`, `groq.ts`, `settings.json` `llm` | The router, through the door of section 5 | M: one route, `router.forward`, about 150 TS lines removed |
| 2 | **Usage counting**, three times | `provider_calls` (new); the `usage` table, written every chat turn and never read; `GroqClient.usage` in memory | `provider_calls`. Stop writing `usage` | S, with 1 |
| 3 | **Secrets in a settings file** | `settings.json` has `groq.apiKey`, `local.apiKey`, `search.braveApiKey` fields (all empty today). The rule is env vars only | Delete the fields; read `BRAVE_API_KEY` from env | S, with 1 |
| 4 | **Watchdog and system view**, twice | Rust `system/` (one `nvidia-smi -l 5`, `sysinfo`, WMI); TS `watchdog.ts` (starts `nvidia-smi` and PowerShell every 3 s), `/v1/system/resources` | `system/guard.rs`. The TS watchdog and its route go | M |
| 5 | **Model launcher and the local model's description** | TS `local-llm.ts` presets, `settings.llm.local`; Rust `[model]` in `asterick.toml` | `system/launcher.rs`, presets in `asterick.toml` | M, with 4. Needs the start, stop and preset controls in Asterick's Settings |
| 6 | **Phone pairing split across two processes** | Rust `remote.rs` (cookie, allow list); TS `remote.ts` (tunnel, code, phones), `isRemote` in `app.ts`, `/v1/remote/*` | `remote.rs` owns all of it; phones in SQLite. The engine then trusts loopback only | M. Security code: move with its tests |
| 7 | **The loopback header written by hand** | `x-asterick` in `bridge.rs` (2), `jobs_proxy.rs`, `remote.rs` (2), `comma/lib/api.ts`; `x-applyer` still accepted in `app.ts` | One `sidecar` helper in Rust; drop `x-applyer` and `APPLYER_*` | S |
| 8 | **Two skill readers** | Rust `skills.rs`; TS `packages/ai/src/skills.ts` (51 lines) over the same folder | The TS reader calls `GET /api/skills` | S. Low value; do when the file is open |
| 9 | **Two chats** | Asterick sessions and agent; TS `chat-agent.ts`, `memory.ts`, `chat-transcript.ts`, `/v1/chats`, which no UI calls | Delete the TS chat, or make a Jobs chat an Asterick session whose tools call the engine | S to delete, M to rebuild. Decision 3 |
| 10 | **Two SSE systems** | `/api/events`; `/v1/runs/{id}/events` | Not merged. Add the `jobs.run` notice so the sidebar chip shows runs | S |
| 11 | **Two queues** | `tasks`; `RunQueue` + `queue.json` | Not merged (section 3) | none |
| 12 | **Privacy filter on one side only** | Rust `privacy.rs`; nothing in TS before a cover letter or an answer is typed into a form | `POST /api/privacy/check` | S |
| 13 | **Two `Task` types in one crate** | `model::Task`, `store::tasks::Task` | Rename the first `Purpose` | S, now |
| 14 | **Event channels merged by hand** | Five streams in `routes.rs::events` | `core/src/events.rs` | S |
| 15 | **Small ones from the review, still open** | The status id of an X link (two versions), `INTENT_URL` (twice), the 32 s read gap (twice), `https://x.com/{handle}` (eight places) | One helper each | S |

Not duplicates, and left alone: the two stores (SQLite and the engine's JSON, each with one owner); the two agent loops (a chat agent and a browser agent are different programs); context fitting in each; the user's writing profile and his job profile (different content; revisit if a third user needs "who the user is").

## 7. Migration plan

Each phase leaves everything working and can stop there.

| Phase | Does | Depends on | Effort |
|---|---|---|---|
| **0. Tonight, no rework** | Providers lands as designed. Vider phase 1 lands as designed: it needs nothing from Asterick. The follow-ups of section 8 are small and do not block either | — | — |
| **1. Platform seams in Rust** | `Purpose` rename and the three new kinds. `core/src/events.rs`. `core/src/media.rs`, its migration, `GET /api/media`. The import-rule test. Never-mention queries to `store/privacy.rs` | Providers merged | M |
| **2. Vider as a studio** | `[studios.vider]`, `studio/vider.rs` with `produce`, the `media.render` handler, the two tools, `DraftCard` preview. Then `media_file` in `x_compose` | Phase 1; Vider phase 1 (the CLI). This is Vider's own phase 2 row "`studio/vider.rs`…" | M to L |
| **3. The model door** | `router.forward`, `POST /api/model/v1/chat/completions`, `GET …/info`. Then the job engine: point the base URL at it behind an env flag (`ASTERICK_MODEL_DOOR=1`), run one discovery and one supervised apply, then delete the old paths and the `llm` settings block. `POST /api/privacy/check` | Phase 1; decision 1 | M |
| **4. Machine guard** | `system/guard.rs` and `launcher.rs`, presets in `asterick.toml`, Settings controls. Run both watchdogs side by side for a day with the TS one in log-only mode, then remove it | — (independent of 2 and 3) | M |
| **5. Access** | Pairing, phones and the tunnel into `remote.rs`; the `sidecar` helper; drop the old names | Phase 4 helps (one fewer reason to call the engine) | M |
| **6. When forced** | The Comma hub into Rust. An `asterick-platform` crate | A second Rust ability, or the X Manager having to run without the job engine | L |

Phases 2, 3 and 4 are independent of each other after phase 1 and can go to three builders at once: they touch `studio/` and `media`, `providers/` and `jobs/packages/ai`, and `server/src/system/`.

## 8. Follow-ups for tonight's builders

**Providers builder** (`crates/core/src/providers/`, `model/`):

1. Rename `model::Task` to `Purpose` before more code names it (duplicate 13).
2. Add `Scene`, `JobRead`, `JobPrivate`; only `Scene` and `JobRead` are public. Keep `is_public` the single place that says so.
3. Keep the hop-picking steps (`why_not`, limits, `note`) free of `ChatRequest`, so `forward` can reuse them on a raw body in phase 3. No new code tonight; just do not weld them to the typed request.
4. Describe the local model once. `[model]` stays the local model's description; `[providers]` adds only the cloud ones.
5. Expose usage at one route (`GET /api/providers/usage` or as named tonight) and stop writing the `usage` table in `store/sessions.rs`.
6. `Router` should not require an X-specific store method: the never-mention list arrives as a `NeverMention` value.

**Vider builder** (`C:\coding\vider`):

1. No key and no network in the binary. Extend the purity test to `crates/cli` and `crates/export`: no HTTP client crate, no read of `GEMINI_API_KEY` or `GROQ_API_KEY`. `tiny_http` for `serve` is the one exception.
2. The vision checks in phases 0 and 1 are a test script, not the engine. Until Asterick's door exists the script may call Gemini with the user's env key; after phase 3 it calls `POST /api/model/v1/chat/completions` with purpose `vision`. Keep that script outside `crates/`.
3. `--out` and `--sheet` are honoured exactly; nothing else is written anywhere. Partial files are removed on failure, so a cancelled task leaves no half GIF in `data/media/tmp/`.
4. The JSON line keeps `file`, `sheet`, `bytes`, `size`, `duration`, `frames`, `fps`; the media row is filled from it.
5. Exit promptly when the parent kills the process (task cancel): no cleanup that can hang.
6. `docs/architecture.md` section 9 says the scene-writing call "gets the card from `vider card`"; add one line that the call itself is Asterick's, through its router, and link here.

## 9. Decisions for the user

1. **Does the privacy rule apply to the Job Manager?** Recommended: yes. The résumé, profile and form screenshots stay on GLM, and only public postings may go to Groq. Cost: apply runs are local-only and blind unless a local vision model is loaded. The alternative is a named exception in `asterick.toml` (`job_private = ["local", "groq:…"]`), visible in the usage table.
2. **Should job runs appear in the one "Working on…" chip?** Recommended: yes, as a notice (duplicate 10), not as tasks.
3. **The job engine's own chat** (`/v1/chats`, no UI). Recommended: delete it; if a Jobs chat is wanted, build it as an Asterick session.
4. **Media retention**: 14 days for rejected, 90 for the rest. Change if posted clips should be kept for good.

## 10. Not checked

- Whether Gemini's OpenAI-compatible endpoint carries tool calls and images well enough for `forward`. It matters only if a job route names Gemini.
- Whether Asterick's own state-changing routes check `x-asterick`. If not, the loopback guard of section 2.11 should cover them too.
- How the providers builder wires the router into `main.rs` and what the usage route is called; that code was still changing while this was written.
- The file input and CDP upload on x.com (already open in `archive/motion-engine.md`).
- Whether the job engine has a single "stop all runs" call for the guard to use.
