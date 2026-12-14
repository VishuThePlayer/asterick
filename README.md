# Asterick

![Asterick system architecture: the browser with the UI and Comma, Asterick in Rust, the job engine in Node, llama-server on the GPU, and the web](docs/architecture.svg)

Asterick is a local AI workbench with two workspaces and a chat.

- **X Manager** watches news, drafts posts and replies for one X account, and learns from what you approve, edit and reject. You press Post on X yourself.
- **Job Manager** finds jobs from company career systems, the web and LinkedIn, and fills applications in your own browser. It asks before it submits.
- **Comma**, a Chrome extension, is how both workspaces read and act in your signed-in browser.

Rust does the X work and serves the UI. A TypeScript sidecar (the job engine) does the job work and relays calls to Comma. One local model on one GPU serves both.

## Contents

- [At a glance](#at-a-glance)
- [Architecture](#architecture)
- [Safety rules](#safety-rules)
- [Subsystems](#subsystems)
  - [Server and background loops](#server-and-background-loops)
  - [Agent loop and context rendering](#agent-loop-and-context-rendering)
  - [GPU gate](#gpu-gate)
  - [Model providers](#model-providers)
  - [X Manager pipeline](#x-manager-pipeline)
  - [Replies](#replies)
  - [Autopilot](#autopilot)
  - [Durable tasks](#durable-tasks)
  - [Learning](#learning)
  - [Comma](#comma)
  - [Job Manager](#job-manager)
  - [System monitor](#system-monitor)
  - [UI](#ui)
- [Data](#data)
- [Model and GPU](#model-and-gpu)
- [Running it](#running-it)
- [Repository layout](#repository-layout)
- [Development rules](#development-rules)
- [Roadmap](#roadmap)

## At a glance

| Process | Address | Code | Role |
|---|---|---|---|
| Asterick | `127.0.0.1:8790` | `crates/server`, `crates/core` | HTTP API under `/api/*`, SSE, the built UI, scheduler loops, the GPU gate, SQLite |
| Job engine | `127.0.0.1:8787` | `jobs/apps/api` | Job discovery, apply runs, the WebSocket hub for Comma, model launcher, watchdog |
| llama-server | `127.0.0.1:8080` | started by `jobs/apps/api/src/local-llm.ts` | llama.cpp with an OpenAI-compatible API; one slot |

| Fact | Value | Where |
|---|---|---|
| Model | `glm-4.7-flash`, 16,384-token window, 2,048 output, 12 agent steps, thinking off | `asterick.toml` `[model]` |
| Cloud providers | Gemini first, then Groq, for public posts, pictures and as a fallback; keys from `GEMINI_API_KEY` and `GROQ_API_KEY`; usage in Settings | `crates/core/src/providers`, `[providers]` and `[routing]` |
| Generations at once | 1, in three lanes: interactive, user, background | `crates/core/src/model/gate.rs` |
| News sources | 1 Hacker News, 13 feeds, 4 X accounts; every 30 to 240 minutes | `asterick.toml` `[[engine.sources]]` |
| Drafting | one story every 45 minutes; paused while 6 drafts wait; drafts expire after 48 h | `crates/server/src/scheduler.rs` |
| Own profile read | every 360 minutes | `asterick.toml` `[x]` |
| Learning | every 30 minutes by default; a run never waits for a number of decisions | `crates/server/src/learning_sync.rs` |
| X reads | one every 30 s across all callers | `comma/lib/tools.ts` |
| Apply runs | 2 in parallel by default (1 to 4), 40 steps each | `jobs/apps/api/src/settings.ts` |
| Watchdog | stops the model at 98 °C, under 2.5 GB free RAM, or under 3 GB commit headroom | `jobs/apps/api/src/watchdog.ts` |
| Database | SQLite in WAL mode, 21 migrations, one connection | `crates/core/src/store` |

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Your browser"]
    UI["Asterick UI<br/>React 19"]
    Comma["Comma<br/>MV3 extension"]
    Tabs["Signed-in tabs<br/>x.com, job sites"]
  end
  subgraph Asterick["Asterick, Rust, :8790"]
    Server["asterick-server<br/>axum routes, loops"]
    Core["asterick-core<br/>agent, engine, tools"]
    Gate["GPU gate"]
    DB[("SQLite<br/>data/asterick.sqlite")]
  end
  subgraph Engine["Job engine, Node, :8787"]
    Api["Hono API /v1"]
    Hub["Bridge hub"]
    Dog["Watchdog"]
    Files[("jobs/data<br/>JSON files")]
  end
  Llama["llama-server :8080<br/>llama.cpp on the GPU"]
  Web["Feeds, Hacker News,<br/>article pages"]
  Boards["ATS APIs, search,<br/>Groq"]

  UI <-- "HTTP and SSE /api" --> Server
  Server --> Core
  Core --> DB
  Core --> Gate
  Gate -- "OpenAI API, streamed" --> Llama
  Llama -. "GPU temperature via nvidia-smi" .-> Gate
  Server -- "HTTP proxy /api/jobs to /v1" --> Api
  Core -- "POST /v1/comma/call" --> Api
  Api --> Hub
  Hub <-- "WebSocket /v1/bridge" --> Comma
  Comma -- "scripting, CDP, HTML fetch" --> Tabs
  Core -- "HTTPS" --> Web
  Api -- "OpenAI API, not gated" --> Llama
  Api -- "HTTPS" --> Boards
  Api --> Files
  Dog -. "kills on danger" .-> Llama
```

How the pieces talk:

| From | To | Protocol | Detail |
|---|---|---|---|
| UI | Asterick | HTTP, SSE | `fetch` on `/api/*`; `EventSource` on `/api/events`, `/api/system/stream` and the chat reply |
| UI | Job engine | HTTP, SSE through Asterick | `/api/jobs/<path>` is forwarded to `<jobs.endpoint>/<path>` by `crates/server/src/jobs_proxy.rs`, body cap 20 MB, with `x-asterick: 1` added |
| Asterick | llama-server | OpenAI chat completions, streamed | `POST {base_url}/chat/completions` from `crates/core/src/model/openai.rs`, always through the gate |
| Asterick | Comma | HTTP, then WebSocket | `POST /v1/comma/call` on the job engine, which relays over the socket Comma opened to `/v1/bridge` |
| Comma | Job engine | WebSocket | `ws://127.0.0.1:8787/v1/bridge`; hello, a ping every 20 s, tool requests and results |
| Job engine | llama-server | OpenAI API, process control | The model router probes `:8080`; `POST /v1/local/start` spawns the server, `POST /v1/local/stop` kills it |
| Asterick | GPU | child process | One long-lived `nvidia-smi -l 5` feeds the gate and the System view |

Two details shape everything else:

- **`crates/core` has no HTTP server and reads no configuration or environment.** The server crate owns config, routes and loops, so the same core can sit behind a desktop shell later.
- **The job engine's model traffic does not pass through Asterick's gate.** A job run can hold the model's single slot while a chat waits. The System view reports it as other clients waiting.

## Safety rules

These are enforced in code, not in settings.

1. **Every post and reply needs your approval, except what the autopilot does inside its own gates.** The autopilot (see [Autopilot](#autopilot)) is the one exception, chosen by the user on 2026-12-12, and it is narrow: it only schedules posts through X's own "Schedule post", at least 60 minutes ahead where you can still delete them, and sends replies that pass every check. Both channels have an off switch, and each pauses itself on trouble. Comma refuses every send or schedule control unless the call carries the autopilot token (below).
   - Engine drafts are stored as `proposed`. `POST /api/drafts/{id}/approve` is the only route that approves one.
   - `ApprovedDraft` has one constructor, `Store::approved_draft`, which returns it only for a draft whose status is `approved` (`crates/core/src/xlab/publish.rs`, `crates/core/src/store/drafts.rs`).
   - The publisher is `ComposerPublisher` (`main.rs` mounts it through the X ability). It has Comma open X's composer with the text written in, and falls back to an `https://x.com/intent/post` link when Comma cannot; either way you press Post on X.
   - Reply suggestions come back with a prefilled intent link each, and "Reply on X" opens the composer the same way. Nothing sends them.
   - The model has no approve or publish tool. The X Manager prompt (`crates/core/prompts/x_manager.md`) says so, and the tool registry has none to call.
2. **Outside callers need your OK to submit.** A caller of `/v1/comma/call` runs as `caller:<name>`, and that includes Asterick itself.
   - Reading works on any page. Clicking and typing work only on hosts you allowed in the Comma side panel (`comma/lib/allowed-sites.ts`).
   - A submit-like click, or Enter in a form, waits up to 40 s for **Allow once** in the panel (`comma/lib/requests.ts`). The caller's own `intent: "submit"` does not count.
   - Password and card fields are always refused, and so is any call carrying `secret`.
   - The allow list, the pause switch and the approvals live in extension storage. Only the side panel writes them, so no API caller can grant itself access.
3. **Apply runs ask before submitting.** The job engine's own runs default to `SUPERVISED`: a click or key with intent `submit` raises an approval that shows what the form holds, and you answer it in the UI or the panel. Buttons that only open or advance a form (Easy Apply, Next, Review) need none. `ASSISTED` behaves the same in the browser agent today. `AUTONOMOUS` skips the approval and exists only as a mode you choose yourself.
4. **Secrets stay out of the model.** Logins sit AES-256-GCM encrypted in `jobs/data/vault.json`; they are decrypted only to fill one form and never enter events, logs or prompts (`jobs/apps/api/src/vault.ts`).
5. **Loopback only.** All three processes bind `127.0.0.1`. State-changing calls to the job engine need `x-asterick: 1`, and `/v1/bridge` accepts only a Chrome or Edge extension origin.

## Subsystems

### Server and background loops

`crates/server/src/main.rs` loads `asterick.toml`, opens the database, builds two agents and starts the loops.

| Loop | Default | What it does | Code |
|---|---|---|---|
| News ingest | checks every 60 s; each source has its own interval | Fetches RSS and Atom, the Hacker News front page, and X pages through Comma. X sources are read every 240 minutes without a tab. A failed feed retries after 5 minutes; a failed X source waits its full interval, unless the bridge was down | `scheduler::ingest_loop`, `crates/core/src/engine/news.rs` |
| Reply loop | one tick a minute; 5 watched accounts, each every 120 minutes, around the clock as configured (`[reply_first]`; the code's defaults are 90 minutes and 11:00 to 21:00 IST) | Reads the next due account on the tab-free path only (`fast_only`, purpose `reply_tier`), stores its posts, and keeps those under 2 hours old as fresh posts. Stops at the read limits, pauses 6 hours after an X wall and until Resume after a second one in a day; news ingest is not affected. Cleans out old data once a day | `scheduler::reply_loop`, `crates/core/src/engine/authors.rs`, `store/authors.rs` |
| Engine | every 45 minutes | Expires stale drafts, then queues the `engine.next` task on the background lane. Skips its first tick so a restart does not start generating | `scheduler::engine_loop` |
| Own profile | every 6 hours | Queues the `x.refresh_own` task, which reads `x.com/<handle>` and `/with_replies` with 3 scrolls each and stores a metric snapshot per post | `scheduler::own_posts_loop`, `crates/core/src/xlab/mod.rs` |
| Post checker | every 5 s | Reads the profile once for every sent post or reply whose check is due, and moves each along its schedule: +20 s, +60 s, +3 min, +10 min, then two follow-up reads of a found post | `scheduler::verify_loop`, `crates/core/src/xlab/checker.rs` |
| Build in public | one tick a minute; 3 episodes a day, 10:00 to 22:00 IST (`[build_in_public]`) | Starts the next episode of the series when the day's plan says one is due and queues the `engine.episode` task. Off when `per_day` is 0 | `scheduler::backlog_loop`, `crates/core/src/engine/backlog.rs` |
| Projects | every 30 minutes (`[projects]`) | Reads the commit subjects of each opted-in repository | `scheduler::projects_loop`, `crates/core/src/projects.rs` |
| Learning | every 30 minutes | Queues the `learning.sync` task: measures every post, works out lessons, studies new outcomes; queues `learning.calibrate` when the reviewer is due | `crates/server/src/learning_sync.rs` |
| GPU totals | continuous | One `nvidia-smi -l 5`; restarts with a back-off from 5 s to 5 minutes | `crates/server/src/system/nvidia.rs` |

Routes live in four files: `routes.rs` (chat, drafts, engine, system, tasks), `learning.rs` (rules, ledger, runs, outcomes, the reviewer), `replies.rs` (reply loop, watched accounts, fresh posts, reply attempts) and `knowledge.rs` (skills, projects, the Now building note, never-mention terms, the build-in-public backlog). Routes that start long work answer `202 { task, deduped }`; see [Durable tasks](#durable-tasks).

| Route | Method | Purpose |
|---|---|---|
| `/api/sessions` | GET, POST | List and create chats |
| `/api/sessions/{id}` | DELETE | Delete a chat; the X Manager session is protected |
| `/api/sessions/{id}/messages` | GET, POST | Read the log; POST appends the message and streams the run as SSE |
| `/api/x/feed` | GET | Feed items, newest first, at most 50; `kind` (the Drafts tab asks for `news`) and a `before` cursor |
| `/api/drafts` | GET | Open drafts |
| `/api/drafts/{id}/approve` | POST | Your approval, with your final text |
| `/api/drafts/{id}/reject` | POST | Rejection with an optional reason |
| `/api/drafts/{id}/publish` | POST | Opens X's composer for an approved draft, or answers with the intent link; `mode` is `post`, `reply` or `quote`. Runs as a `draft.publish` task and answers when it ends, so the attempt is opened even if the page leaves |
| `/api/drafts/{id}/verify`, `/posted`, `/not-posted`, `/restore-siblings` | POST | Check for the post now (`?dry_run=true` judges a fresh read and keeps nothing); say it is posted, with its link when you have it, or that it was not; bring back the story's other versions |
| `/api/engine/next` | POST | Queue drafting the best unhandled story (user lane); `202` |
| `/api/engine/stories/{id}` | POST | Queue drafting one story (user lane); `202` |
| `/api/engine/stories/{id}/quote` | POST | Queue quotes of a story that is an X post (user lane); 422 for any other story. Nothing is sent: the user picks Quote in the Queue |
| `/api/tasks`, `/api/tasks/{id}` | GET | Tasks newest first (`kind`, `state`, `owner`, `limit`; `state=active` is queued or running); one task with its result |
| `/api/tasks/{id}/cancel` | POST | Cancel a queued task, or drop a running one's work; 409 for `reply.compose` and `draft.publish`, which have already started on X |
| `/api/x/report` | GET | Counts and medians of own posts' 24 h views, raw score and views pairs of posted drafts (2 h and 24 h), and the X read meter |
| `/api/replies/suggest` | POST | Queue reply options for a post URL (user lane); `202`. The last 5 are `GET /api/tasks?kind=reply.suggest_url` |
| `/api/replies/candidates` | GET | Fresh posts (under 2 hours old) from watched accounts, accounts your replies did best on first. Each carries its newest `suggest` and `quote` task, with the options in `suggest.result`, and its open `reply` attempt |
| `/api/replies/candidates/{id}/suggest`, `/quote`, `/dismiss` | POST | Queue reply options for a fresh post (reads its thread only with 5 or more replies); queue quote drafts for the Queue (no X read); remove it |
| `/api/replies/candidates/{id}/check` | POST | "Check again": look for your reply now. For a reply sent before Asterick was watching, it opens an attempt dated from the first suggestion |
| `/api/replies/compose` | POST | Opens X's composer with the chosen reply written in it and starts looking for the reply on X; you press Post there. Runs as a `reply.compose` task and answers when it ends |
| `/api/replies/attempts/{id}/verify`, `/posted`, `/not-posted` | POST | Look now; say the reply is on X, with its link or by saying yes to a possible match; say it was not posted, or no to a possible match |
| `/api/replies/loop`, `/api/replies/loop/resume` | PUT, POST | The reply loop's switch; resume after walls |
| `/api/authors`, `/api/authors/{handle}`, `/api/authors/{handle}/pin` | GET, POST, DELETE, PUT | Watched accounts with your reply results and suggestions; add a handle or admit a suggestion; remove; pin or unpin |
| `/api/me/posts`, `/api/me/refresh` | GET, POST | Your posts with latest metrics; queue a read of your profile (`x.refresh_own`, `202`) |
| `/api/skills`, `/api/skills/{name}` | GET | The skill library and one skill |
| `/api/projects`, `/api/projects/{id}`, `/api/projects/{id}/refresh`, `/api/projects/{id}/activity` | GET, POST, PATCH, DELETE | Projects the series and chat may draw on, their settings, a git log read, and recent commits |
| `/api/now-building`, `/api/never-mention`, `/api/never-mention/{id}` | GET, PUT, POST, DELETE | The one-line Now building note; terms no draft may mention |
| `/api/backlog`, `/api/backlog/{seq}/posted` | GET, POST | The build-in-public episodes and their progress; mark one as posted |
| `/api/learning/rules`, `/api/learning/rules/{id}` | GET, POST, PATCH, DELETE | Learned rules; DELETE removes one for good and leaves its text in the ledger |
| `/api/learning/ledger` | GET | The newest 50 changes to what the writer is taught, and the ones that were refused, each with a plain `summary` |
| `/api/learning/overview` | GET | The voice profile, the medians of his posts against Asterick's, the run status and the reviewer |
| `/api/learning/outcomes` | GET | Every measured post (the newest 100) and the medians per group |
| `/api/learning/reviewer`, `/api/learning/reviewer/measure` | GET, POST | Whether the reviewer decides and its measurements; POST queues a new one |
| `/api/learning/sync` | GET, POST | Status; POST queues a `learning.sync` task and returns 202 |
| `/api/learning/sync/settings` | PUT | `auto` and `every_minutes` (15, 30, 60, 180 or 360) |
| `/api/system`, `/api/system/stream` | GET | One snapshot; a snapshot every 2 s as SSE |
| `/api/events` | GET | SSE: `feed`, `drafts`, `learning`, `gate` and `task` events |
| `/api/status` | GET | Whether the model server and Comma answer |
| `/api/jobs/{*path}` | any | Proxy to the job engine |
| `/api/auth/session`, `/api/auth/login` | GET, POST | Phone access: whether this browser is the laptop or a phone on the tunnel and is paired; trade the pairing code for the session cookie |

Anything else serves the single-page app from `web/dist`, with `index.html` as the fallback.

### Agent loop and context rendering

There are two agents with the same model and store (`main.rs`, `agents`):

| Agent | Prompt | Tools |
|---|---|---|
| Chat | `system_prompt` in `asterick.toml` | `web_search`, `read_web_page`, `x_read_timeline`, `save_draft` |
| X Manager | `crates/core/prompts/x_manager.md` | `web_search`, `read_web_page`, `x_read_timeline`, `x_news_top`, `x_draft_story`, `x_drafts`, `x_post_stats`, `x_remember_rule` |

A session of kind `x_manager` routes to the X Manager agent. Each turn it also gets a state brief computed from the database: the time, drafts waiting, the latest post with views and likes, followers, and active rules (`xlab::state_brief`).

```mermaid
sequenceDiagram
  autonumber
  participant UI as UI
  participant S as asterick-server
  participant A as Agent
  participant DB as SQLite
  participant G as GPU gate
  participant L as llama-server
  participant T as Tool

  UI->>S: POST /api/sessions/ID/messages
  S->>DB: append user message
  S-->>UI: SSE stream opens
  loop up to max_steps (12)
    A->>DB: read the session log
    A->>A: render context (prefix, then note last)
    A->>G: chat request, lane interactive, label "Chat reply"
    G->>G: wait for turn and pause
    G->>L: POST /v1/chat/completions (stream)
    L-->>A: text deltas and tool calls
    A-->>UI: text_delta events
    A->>G: drop the stream, gate released
    A->>DB: append assistant message
    alt the reply has tool calls
      A-->>UI: tool_started
      A->>T: dispatch
      Note over T,G: x_draft_story calls the model itself, on the user lane
      T-->>A: output and sources
      A-->>UI: tool_finished
      A->>DB: append tool result
    else no tool calls
      A-->>UI: finished with tokens per second
    end
  end
```

Rules of the loop (`crates/core/src/agent.rs`):

- Every message is appended to the log as it is produced, so an interrupted run loses nothing already done.
- The model is released before tools run. A tool that writes with the model (`x_draft_story`) would otherwise wait forever on the gate.
- A tool failure is output too: the model sees the error text and can correct itself.
- The run ends with `StepLimit` after `max_steps`, `OutputTruncated` when a reply hits the output limit, and `EmptyResponse` when the model returns nothing.

Context rendering (`crates/core/src/context.rs`) builds a fresh view of the append-only log for every request. The log is never edited.

```mermaid
flowchart TD
  Log["Session log<br/>append-only"] --> Close["Close interrupted calls:<br/>every tool call without a result<br/>gets a 'Not done' result"]
  Close --> Stub["Stub old tool results:<br/>all but the newest 3 become<br/>one line with a 120-char preview"]
  Stub --> Units["Group into exchanges:<br/>a message plus the tool results after it"]
  Units --> Pin["Pin the system prompt<br/>and the first user message"]
  Pin --> Fit["Add exchanges newest first<br/>until the input budget is used.<br/>The newest is always sent"]
  Fit --> Note["Append the per-run note<br/>as the last message"]
  Note --> Out["Messages sent to the model"]
```

- **Stable prefix.** The system prompt, the first user message and the kept history do not change between turns. llama-server reuses its cache for the longest unchanged prefix, so only the new tail is read.
- **Note last.** The state brief changes every turn because it carries the time. `render_with_note` sends it as the final system message, after shrinking the window by the note's size. At the front it would make the server re-read the whole conversation on every turn.
- **Interrupted calls.** A crash or restart can leave a tool call without a result. `close_interrupted_calls` gives each one a stand-in result that says it did not run. Without it the model reads its own promise as done, and some providers reject a call with no answer.
- **Budget.** Input budget is `window - output`. Tokens are estimated at 5 per 18 characters plus 4 per message. An assistant message and its tool results are kept or dropped together.

### GPU gate

`GatedModel` (`crates/core/src/model/gate.rs`) wraps the model client. Every generation in Asterick goes through it: chat, drafting, replies and learning.

| Lane | Who | Set by |
|---|---|---|
| `interactive` | A chat reply | `Agent::step` |
| `user` | A button you pressed: Draft next, Suggest replies, Learn now, and `x_draft_story` from chat | `Labelled::new(.., Lane::User, ..)` in `routes.rs`, `tools/x_manager.rs`, `learning_sync.rs` |
| `background` | Scheduled drafting and scheduled learning | `scheduler.rs`, `learning_sync.rs` |

```mermaid
flowchart TD
  Req["Request arrives<br/>with a lane and a label"] --> Queue["Join the waiting list"]
  Queue --> Busy{"A generation<br/>is running?"}
  Busy -- yes --> Wait["Wait for a change"]
  Wait --> Busy
  Busy -- no --> Hold{"Background lane and a chat<br/>reply finished under 90 s ago?"}
  Hold -- yes --> Wait
  Hold -- no --> Head{"Highest lane,<br/>oldest first?"}
  Head -- no --> Wait
  Head -- yes --> Pause{"Pause since the last<br/>generation is over?"}
  Pause -- no --> Cool["Cooling: wait until ready,<br/>or sooner if overtaken"]
  Cool --> Busy
  Pause -- yes --> Run["Run. The gate stays closed until<br/>the stream is read to its last<br/>event or dropped"]
  Run --> Done["Release. Record the finish time"]
```

The pause before a generation depends on the lane and the GPU temperature (`pause_for`):

| Lane | Under 80 °C | 80 to 84 °C | 85 to 89 °C | 90 to 92 °C | 93 °C and above | Unknown |
|---|---|---|---|---|---|---|
| interactive | 0 s | 0 s | 5 s | 5 s | 15 s | 15 s |
| user, background | 15 s | 30 s | 30 s | 60 s | 60 s | 15 s |

- A running generation is never cancelled.
- Background work stays out for 90 s after a chat reply (`CHAT_HOLD`), so a follow-up message does not land behind a draft and the conversation stays in the model's single slot.
- Dropping a slot at any point leaves the queue or releases the model, so a disconnected client cannot block it.
- The gate publishes a snapshot (running, waiting in start order, `cooling_until`) on every change. `/api/events` forwards it, and the chat shows what it is waiting behind.
- The gate also measures speed: stream chunks per second while generating, and `completion_tokens` over elapsed time when a reply finishes.

### Model providers

Every model call goes to a router (`crates/core/src/providers/`) that is the one `ModelClient` the rest of the code sees. Behind it are three providers:

| Provider | Models | Role |
|---|---|---|
| GLM-4.7-Flash, local | the model in `[model]`, behind the GPU gate | Free and unlimited. First stop for everything, and the only one that sees private work |
| Gemini | `gemini-3.5-flash`, `gemini-3.5-flash-lite` (vision), `gemini-3.1-flash-lite`, `gemini-embedding-2` | The preferred cloud provider: pictures, replies and quotes when the route says so, embeddings |
| Groq | `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` | Fast text fallback; no vision |

Each request carries a `Purpose` (`chat`, `post`, `learn`, `reply`, `quote`, `vision`, `embed`, `scene`, `job_read`, `job_private`, `other`), and `[routing]` in `asterick.toml` gives each purpose its providers in order. The router tries them in turn and moves on at a 429, a 5xx, a timeout, a refused key or model, or a local model that is down or loading. Replies and quotes go GLM, then Gemini 3.5 Flash, then Groq; pictures go to Gemini 3.5 Flash-Lite, then 3.5 Flash, then 3.1 Flash-Lite.

**Privacy rule, in code** (`providers/guard.rs`, tested). The free tiers may use what they receive to improve the provider's products, so only public X posts, web pages and images may leave the machine.

- A purpose is public or it is not (`Purpose::is_public`): reply, quote, vision, embed, scene and job_read are; chat, post, learn, job_private and anything unlabelled are not, except job_private under the exception below. A route that names a cloud provider for a private purpose stops Asterick from starting.
- Inside a public purpose, text wrapped by `guard::private` (the profile, and what the user taught the writer) goes to the local model and is cut before anything is sent to the cloud, so a quote written by Gemini is written without the profile.
- **One named exception.** `[providers.privacy] job_data_to_cloud = true` in `asterick.toml` (the user's decision of 2026-12-12) lets job-application data (resume, profile, form answers and screenshots, purpose `job_private`) go to Gemini and Groq, so the job engine keeps using Groq and can use Gemini for pictures. It is off in the code's defaults and listed in the file with a comment; setting it to `false` puts job data back under the rule. It opens nothing else: chat, post and learn stay local, and the checks below still apply.
- Last, anything bound for the cloud is checked: a term on the never-mention list, a secret, an e-mail address or a local path keeps it on the local model.

**Limits.** The cloud providers keep their own limits, set per model under `[providers.*.limits]` (requests a minute, tokens a minute, requests a day; 0 is none). They are cautious guesses, because Google shows the real per-project numbers only behind a sign-in, so raise them to what aistudio.google.com/rate-limit says. A model at its limit is skipped before it is called, and one that answered 429 is left alone for a minute. The daily count resets at midnight US Pacific time, 13:30 IST in winter. Cloud calls never wait in the GPU gate's lanes or for its cooldown.

**At once.** Work whose route starts with a cloud model that may see it runs `[providers] parallel` items at a time (3): the stories of a drafting run, the posts a reply pass judges (the most viewed reply that passes is sent; the rest wait, in memory, until the pace allows them and while their posts stay fresh), the pictures of a post, the reviewer's calls. `ModelClient::parallel` says how many; the router answers 1 when the first step with a key is `glm` or the task may not leave the machine, so work for the local model goes one by one through the GPU gate. When every cloud quota is spent, the extra items wait in the gate like any other local work.

**Usage.** Every call that reaches a provider is a row in `provider_calls` (migration 0021): provider, model, purpose, outcome, tokens, time. Settings, Providers shows each model's requests today (against its limit), tokens, errors, last 429, time to the daily reset, who served each purpose, and the routes. `GET /api/providers/usage` is the same data. Local calls are listed as free.

**Comparing providers.** `asterick bench providers --db <copy of the database>` runs the same stored posts and stories on GLM, Gemini 3.5 Flash, Gemini 3.5 Flash-Lite and Groq gpt-oss-120b, scores them with the existing reviewer prompt run blind by Gemini 3.5 Flash, and writes `docs/benchmarks/providers-<date>.md`. It refuses to run without `--db`, so it never touches the live database; run it on a copy.

### X Manager pipeline

```mermaid
flowchart TD
  subgraph Ingest["Ingest, no model"]
    Src["Feeds, Hacker News,<br/>X accounts via Comma"] --> Rec["record_news:<br/>drop items older than 72 h,<br/>join stories by headline"]
    Rec --> Rank["rank: skip essays and questions,<br/>score by coverage, points,<br/>niche, tools, freshness"]
  end
  Rank --> Mat["Material: headlines, summaries,<br/>first article's paragraphs"]
  Mat --> HasArt{"Article or<br/>200+ chars of summary?"}
  HasArt -- no --> SkipA["Mark story processed<br/>with the reason"]
  HasArt -- yes --> Write["Write: 4 versions in different formats<br/>plus learned rules and examples"]
  Write --> Checks["House rules in code"]
  Checks --> Review["Review: one call scores all versions"]
  Review --> Gates{"Grounding 7+, specificity 5+,<br/>context 6+ for standalone posts,<br/>total 6.5+?"}
  Gates -- "none pass, round 1" --> Feedback["Feedback: rejected texts with reasons,<br/>scores and the editor's fix"]
  Feedback --> Write
  Gates -- "none pass, round 2" --> SkipB["Mark story processed:<br/>nothing scored 6.5"]
  Gates -- pass --> Revise["Best draft under 8.5:<br/>apply the reviewer's fix once"]
  Revise --> Verify["Verify: every claim needs an exact<br/>quote that is in the source"]
  Verify -- "unsupported or check failed" --> Drop["Drop the draft"]
  Verify -- ok --> Media["Media: curated GIF only when it lands,<br/>image or video only at 8+"]
  Media --> Store["Store as proposed.<br/>Keep the best 2 per story"]
  Store --> Approve["You approve, edit or reject"]
  Approve --> Intent["Publish: Comma opens the composer,<br/>or the x.com/intent/post link"]
  Approve --> Learn["draft_events feed the learning loop"]
```

Each stage, with its file under `crates/core/src/engine/`:

| Stage | File | What it does | Numbers |
|---|---|---|---|
| Ingest | `news.rs`, `../store/news.rs` | Canonical URLs dedupe items. Two headlines are one story when at least half of their distinct words match | Items older than 72 h are ignored; stories group within 48 h |
| Rank | `rank.rs` | Plain arithmetic. `(3·coverage + 2·log10(points+1) + 2.5·niche + 5·tools) × freshness` | Freshness halves every 12 h; niche counts up to 3, tools up to 2 |
| Material | `material.rs` | Up to 6 items' headlines and summaries, plus up to 3,000 characters of the first article. An X post is its own article | Article fetch timeout 15 s; paragraphs under 60 characters are dropped |
| Write | `write.rs`, `prompts/writer.md` | One JSON call returns an angle and 4 posts, or a skip with a reason. Formats: reaction, contrast, discovery, take, recognition, question | 2,600 tokens, 2 attempts |
| Checks | `checks.rs` | 280 characters; banned phrases; engagement bait ("agree?", "thoughts?", "who else", "rt if", "like if", "follow for", "drop a", "comment below"); no hashtags, emoji or links; no lecture-style advice; no restated punchline; one concrete detail shared with the source; no unsourced superlative, speaker or number | No model |
| Review | `review.rs`, `prompts/reviewer.md` | Scores hook, specificity, context, voice, shareability, replyability, grounding, risk and media, and suggests one fix. Total is `0.25·hook + 0.25·max(shareability, replyability) + 0.20·context + 0.15·voice + 0.15·specificity`: a post has to be sendable or answerable, not both. Risk (higher is worse) is not in the total and drops nothing; at 6 or more the draft card shows "may read as bait". All scores are kept in `drafts.scores` | 1,000 tokens |
| Retry | `pipeline.rs` | If nothing reaches 6.5, a second round is told exactly why the first failed | 2 rounds |
| Revise | `write.rs`, `prompts/revise.md` | The reviewer's fix is applied once to the best draft if it scored under 8.5. A revision that breaks a house rule is discarded | 600 tokens |
| Verify | `verify.rs`, `prompts/verify.md` | The model lists each factual claim with an exact quote. Code checks that the quote is at least 12 characters and really is in the source. A draft that cannot be verified is not stored | 900 tokens |
| Media | `media.rs`, `prompts/media.md`, `prompts/gifs.tsv` | A GIF is possible only for a setup of 120 characters or fewer that ends in a colon. It must be on the curated list and rated 8 or more; if none fits, the draft is dropped, because the setup is half a joke | 200 tokens |
| Copies | `dedupe.rs` | A draft that shares 6 consecutive words with a stored post from the last 30 days, or with the X post it answers, is dropped and the post is logged | No model |
| Store | `../store/engine.rs` | Saved as `proposed` with score, review note and media; a `draft` item joins the stream | Best 2 per story |

Each model call's result is stored before the next one starts, so a crash loses at most the call in flight. A story whose output the model cannot get right is marked processed with the error, so it is not picked again on every run.

Draft lifecycle:

```mermaid
stateDiagram-v2
  [*] --> proposed: engine or the save_draft tool
  proposed --> approved: you approve, with your final text
  proposed --> rejected: you reject, with an optional reason
  proposed --> expired: 48 h without a decision
  approved --> intent: publish opens the composer or returns the intent link
  intent --> [*]: you press Post on X
  rejected --> [*]
  expired --> [*]

  note right of approved
    Logged as approved, or edited
    when your text differs
  end note
  note right of expired
    expired_at is set. It is not
    a decision, so no event is logged
  end note
```

The routes behind these transitions are `POST /api/drafts/{id}/approve`, `/reject` and `/publish`. `reply` and `quote` modes need a draft whose source is an X post: `reply` adds `in_reply_to`, `quote` adds the post URL. A text over 280 characters is refused.

### Replies

`POST /api/replies/suggest` with a post URL queues a `reply.suggest_url` task (`crates/core/src/engine/reply.rs`), as `POST /api/replies/candidates/{id}/suggest` queues `reply.suggest` for a fresh post. The task:

1. Reads the post and up to 8 existing replies through Comma (`x_read_timeline`, 1 scroll).
2. Searches the web for the post's first 12 words and keeps 4 results as context. A failed search is not an error.
   Pictures and a quoted post are put into words first (see below).
3. Adds your 3 best replies by views and any reply lessons from the learning loop.
4. One model call (700 tokens, `prompts/reply.md`) returns suggestions. Each passes `check_style`, the same house rules without the source checks.
5. A claim check (`prompts/verify_replies.md`, one call for all options) lists what each option asserts and needs the exact words from the post, its quote, the picture description or the context to back each claim; a reply asserting what none of them says is dropped with its reason.
6. Each kept suggestion gets a prefilled `https://x.com/intent/post?in_reply_to=…` link. The kept options, with the rejected ones and their reasons, are the task's result; the kept ones are also saved to `reply_suggestions`, in the same transaction that ends the task.

**Pictures and quoted posts** (`engine/seen.rs`). The writer sees only text, so a post of "👀👀" and a picture got invented replies. Comma's reader now returns each post's image URLs (`pbs.twimg.com/media`) and the quoted post's author, text and pictures from the embedded copy, with no extra X read; they are stored on `posts`. A vision model (Gemini 3.5 Flash-Lite first) describes each picture, including any text in it, once; the description is kept in `image_notes` and goes into the reply and quote prompts as `IMAGE ...` and `QUOTED POST ...` lines. Only `pbs.twimg.com` is ever fetched. What still cannot be seen is said out loud: the prompt gets a `NOTE` line telling the writer to make no claim about it, and the card says "has an image I can't see" or "quotes a post I couldn't read". Posts with a video or GIF are owned up to the same way.

A suggestion that shares 6 consecutive words with a stored post or with the post it answers is rejected before the style check.

When your profile is read later, a reply whose first 40 characters match a suggestion under the same parent is linked to it, so replies get measured against their suggestions.

**Reply verification.** "Reply on X" queues `reply.compose`, which opens the composer and opens an attempt in `post_attempts` with no draft: one table, one checker and one schedule serve drafts and suggested replies (`store/attempts.rs`, `xlab/checker.rs`). The candidate row shows "Checking X…". The matcher (`xlab/verify.rs`) never takes a reply to another post, however alike the words:

| What is found | Result |
|---|---|
| A reply under the same post, similarity 0.50 or more | Confirmed |
| A reply under the same post, similarity under 0.50 | Asks: "You replied to @handle with different words. Is this it?" |
| Two candidates within 0.15 of each other | Asks |
| A reply whose parent was not on the page | The text rules alone: similarity 0.80, or 90% of the draft kept, or 90% of the post from the draft |

On a confirm the attempt links the posted reply, tracks its views with two follow-up reads, links the suggestion it came from, marks the candidate `replied` and adds a performance item. "Check again" on a candidate opens an attempt for a reply sent before Asterick was watching; any stored reply of yours under a post marks it `replied` whatever the words.

### Autopilot

Decided by the user on 2026-12-12: no more approving each post, and no waiting for a track record ("don't wait, start it, learn by mistakes"). Both channels are on unless switched off. The design is `docs/design/archive/todo-autopilot.md` and `learner-v2.md` section 5, without the 20/30-sample promotion gate and the first-week ramp; every quality check, the pacing, the 60-minute lead, the off switches and the auto-pause are kept. Code: `crates/core/src/autopilot/` (`mod.rs` settings, pacing and checks; `posts.rs`; `replies.rs`; `reader.rs` the second reader), `store/autopilot.rs`, `crates/server/src/autopilot.rs` (the timer and the routes), `ui/src/x/Autopilot.tsx`.

**Posts.** Every 5 minutes (after a 30 s tick settles earlier items) `posts::tick` plans a slot, then looks at up to 12 proposed drafts.

| Check (all pass/fail) | What it asks |
|---|---|
| House rules | `check_fixed` (no bait, cliché, link, hashtag, over 280) and the privacy rule |
| Duplicate | no 6 words in a row from a post of the last 30 days |
| One per story | no other draft of the story posted, approved or taken by the autopilot |
| Fresh at the minute it goes out | a news story under `news_max_age_hours` (24); a reaction to a post on X under `x_max_age_hours` (12); build-in-public episodes always |
| Source understood | a quote's source post has no picture or quoted post the writer could not see |
| Grounding | the source is read again just now and the claim checker (`verify.md`) must find nothing unsupported |
| Risk | the second reader, a model that did not write the draft (`Purpose::Check`), answers: anything unsupported, would a stranger mute it, could it embarrass him. Any yes, or no answer, stops it |
| Reviewer | only once it is trusted: `reviewer::pick` chooses which passing draft goes out, or none (see [Learning](#learning)) |

The editor's marks out of ten (`drafts.score`, `drafts.scores`) decide nothing here: that rubric scored his real posts below drafts, and no draft ever cleared the old bars. Until the reviewer's newest measurement is recent and above its bar the gate is *interim*: the newest passing draft goes, at most `interim_per_day` (1) a day. After, it is *full*: the reviewer chooses and `per_day` (2) is the pace. `GET /api/autopilot` says which in `posts_gate`.

Pacing: `min_gap_hours` (3) apart, counting his own posts too, only between `window_start` and `window_end` (09:00 to 23:00 IST), on a 15-minute mark, and never closer than 60 minutes ahead (`lead_minutes` cannot go below 60). A draft that passes is approved by the autopilot (no `approved` event for the learner), and Comma's `x_compose` is called with `autopilot: "posts"` and `schedule_at`. Comma opens the composer, fills the text and any GIF, opens X's scheduler, sets the date and time, checks the composer says "Will send on ...", presses Schedule and waits for the composer to close. Asterick then opens a `post_attempts` row that starts at the scheduled time, so the existing checker finds the post on the profile 20 seconds after it goes out and confirms it. Drafts that were scheduled leave the Queue and show under Autopilot, "Scheduled on X", with a link to X's scheduled list.

**Replies** (`docs/design/reply-pipeline-v2.md`). Every 30 seconds `replies::tick` scores the fresh posts from watched accounts that are under `max_age_minutes` (30), that the user is not working on and that the autopilot has not looked at: `ln(1 + views / age) - 0.5 ln(1 + replies) - 1` for each reply sent to that author in the last hour, a soft penalty and no limit. It reads each post once (`reply::gather_candidate`: the thread when it has 5 replies or more, the pictures, and a web search only for what the post names), then up to 2 rounds of `reply::write_and_judge`: 4 options (two reactions, a take or, with a relevant search result, an added fact, and a question), his typography (narrow and no-break spaces, no-break hyphens and curly quotes made plain, a capital first, a long dash refused), no copied wording, his style; then one judge call on the `check` route, never on the model that wrote (the router leaves it out), for typed claims (number, event, quote, picture) checked against the source, whether each option fits the post and sounds like him, whether it is noise, and whether the post is one to stay away from. The second round is told each option turned down and why. Code then needs all of: in time; understood (no `NOTE`; a video seen by its first frame takes a reaction only); not sensitive (a list of grief, religion, legal fights, ads and culture-war terms, and the judge's `post_sensitive`; politics as such is the judge's call); the judge says it fits; no "as a dev" or "in tech we" (`forced_niche`); under a post outside his niche only a short reaction; not empty (2 words or more, not "Real" or "Same"); clean; an opener none of the last 20 replies used; not a copy; no reply of his under the post; every figure in the source (`numbers_in_source`); not noise. Reactions go first. Pacing: `per_hour`, a gap drawn between `min_gap_minutes` and `max_gap_minutes` (3 to 7), 08:00 to 24:00 IST; the freshest passed reply goes first, and one that waits is dropped once its post is past `max_age_minutes`. `autopilot_log.meta` keeps the kind, the lag, the post's views and replies then, the writer and judge models, the rounds and the calls. Replies cannot be scheduled on X, so this is the one place a send control is pressed: `x_compose` with `autopilot: "replies"` presses Reply. The reply is then verified by an ordinary reply attempt.

**Comma's guard** (`comma/lib/x-compose-rules.ts`, `grantFor`, with tests). `x_compose` still refuses Post, Reply, Send and Tweet. A call earns a grant only if all of these hold: the caller is `caller:asterick` or `caller:asterick-auto`; it carries `autopilot: "posts"` with `schedule_at` at least 60 minutes ahead on a 15-minute mark and a post or quote mode (the grant lifts only "Schedule" and "Schedule post"), or `autopilot: "replies"` with a reply mode and a numeric `in_reply_to` (the grant lifts only "Reply"). Asterick sends the token only for an enabled, unpaused channel. The user's own compose path (`xlab/publish.rs`) never sends it; a test checks that.

**Pausing.** Each channel has the user's switch (`settings` keys `autopilot.posts.off` and `autopilot.replies.off`) and a pause that only the user clears. It pauses itself when X shows a wall, a press fails, a press never reports back, a reply's composer does not close, or two items in a row never turn up on X (a scheduled post deleted or cancelled from X's list, or a reply that never appeared). A failed press returns the draft to the queue as a suggestion. Posts and replies that fail a check are left as suggestions with the failed check kept.

**Learning from mistakes.** Every decision is a row of `autopilot_log` (migration 0023) with its checks, its status (`scheduling`, `scheduled`, `posted`, `missing`, `failed`, `skipped`; replies `sending`, `sent`, `posted`, `unverified`), the post found on X and its views at 2 h and 24 h (the highest snapshot by 3 h and 26 h; the own-profile reads provide them). A scheduled post that is not on X 30 minutes after its time, or that the user marks "I deleted it", is `missing`: its draft becomes `rejected` with reason `cancelled_on_x` and a `rejected` draft event, a strong negative for the learner. A post that went out gets the usual `posted` event. The X Manager's Autopilot tab shows the switches, the scheduled list and the log.

**Settings.** `[autopilot.posts]` and `[autopilot.replies]` in `asterick.toml`, each with `enabled = true` and the numbers above. Settings are read at start-up.

### Durable tasks

A long action is a task: a row in `tasks` that a runner works through, so the work outlives the page that asked for it and the process that ran it. A route validates, queues the task and answers `202 { task, deduped }`; it never runs the work. The design, and why it is a table rather than BullMQ, is in `docs/design/archive/durable-tasks.md`.

| Kind | Does | Pool | Owner | On restart | Cancel |
|---|---|---|---|---|---|
| `reply.suggest`, `reply.suggest_url` | Reply options for a fresh post or a pasted link; retried up to 3 times | user | `candidate:<id>`, `url:<status id>` | queued again | yes |
| `reply.quote` | Quote drafts of a fresh post | user | `candidate:<id>` | fails | yes |
| `engine.next`, `engine.story`, `engine.quote`, `engine.episode` | One pass of the drafting pipeline | user, or background when the timer queued it | `story:<id>` | fails | yes |
| `x.refresh_own` | Reads the profile and the replies page; retried once | io | none | queued again | yes |
| `reply.compose`, `draft.publish` | Opens X's composer, then opens the attempt that looks for the post | io | `candidate:<id>`, `draft:<id>` | fails | no |
| `learning.sync` | A learning run; `learning_syncs` keeps its history | user or background | none | fails | yes |

- **Three workers**, each running one task at a time: `user` and `background` take model work by lane, `io` takes everything that never calls the model, so a profile read that waits 32 s between its two pages never holds up a generation. They defer to the GPU gate and the X read ledger, which stay the only arbiters of the GPU and of X (`crates/core/src/tasks/mod.rs`).
- **Dedupe.** A task with a `dedupe_key` that is queued or running is returned instead of a second one, so pressing a button twice, or the button and its timer, runs once. A user asking for work the schedule queued moves it to the user lane.
- **Restarts.** At start `tasks::recover` puts kinds that are safe to repeat back in the queue (the background lane waits 2 minutes) and fails the rest with "Asterick stopped during this. Press it again." The drafting pipeline and the composer are never repeated: they write half-way through, or would write twice.
- **Retries** happen only for a `Retry` error (Comma or the model server not reachable, Comma's own read spacing) and only for kinds with more than one try: 30 s, then 2 minutes. A budget refusal or a wall fails at once, as a retry would only spend reads.
- **Results** commit with the task, in one transaction: for `reply.suggest` the saved options and the candidate's `suggested` state. A candidate carries its newest task of each kind, so the options are there when the page is opened again.
- **Events.** Every change is announced as `{ "type": "task", id, kind, title, owner, state, progress }` on `/api/events`. The UI keeps the open ones, shows them as a "Working on…" chip in the sidebar footer with Cancel where allowed, and raises a toast when one fails.
- **Retention.** Finished tasks are pruned after 14 days, failed ones after 30; the result of an `engine.*` task is cleared after 2.

The loops stay timers: the engine, build in public, own profile and learning loops decide when and queue a task, so the button and the timer share one. The post checker, reply loop, news ingest, projects loop and the daily prune stay loops.

### X read budget

Every X read goes through `BridgeClient::read_timeline` and is a row in `x_reads` (purpose, who asked, URL, `html` or `page`, posts, outcome). Reads nobody asked for (news, own profile) stop at 70 in a rolling 24 hours; nothing is read past 85, and a refused read says so instead of queueing. A scheduled read waits while one the user asked for (Suggest replies, post verification, Refresh, the chat tool) is waiting. The 30 s spacing itself cannot be jumped. Comma's own spacing and limits are unchanged.

The scheduled budget as built: your own profile 8 reads a day (2 pages every 6 hours), the 4 X news sources 24 (every 240 minutes), the reply loop at most 35 (5 accounts, 7 reads each in the 10-hour window; the loop stretches its cadence rather than pass 38). That is about 67 of the 70 scheduled reads, leaving the gap to 85 for reads you trigger. Accounts under 500 followers are dropped from the loop after their first read; there is no upper limit. Only accounts you add, or admit from "Suggested", are ever read.

### Learning

The design and its numbers are in `docs/design/learner-v3.md`. In short: it learns from what posts earned and from what he decided, a run never waits for a quota of decisions, and a reviewer is measured before it is trusted.

```mermaid
flowchart LR
  P["Profile reads"] --> O[("post_outcomes:<br/>every post on his account,<br/>his and Asterick's")]
  D["He takes, edits or<br/>turns down a draft"] --> E[("draft_events")]
  O --> L1["Lessons from numbers<br/>(code)"]
  E --> L1
  E --> R1["Reflection on one decision<br/>(model, at once)"]
  O --> S["Study: pairs of posts<br/>(model, when new)"]
  E --> S
  L1 --> RU[("rules + ledger")]
  R1 --> RU
  S --> RU
  O --> X["Examples: his best posts,<br/>Asterick's flops"]
  O --> V["Voice profile"]
  RU --> W["Writers"]
  X --> W
  V --> W
  O --> K["Known texts"] --> RV["Reviewer, measured"]
  E --> K
  RV --> G["Posts gate"]
```

**Outcomes** (`store/outcomes.rs`, table `post_outcomes`). After every read of his profile, code measures every post on his account: who wrote it (`him`, `asterick`, or `edited`), whether autopilot sent it, views at 2 h and 24 h (the highest reading by 3 h and 26 h), the views of the post it answered, its reach (views per 1,000 of the parent's, under parents of 1,000 views or more) and where views and reach stand among his own posts of the kind (`pct`, `reach_pct`; `standing` is the two together). A post has a standing once it is a day old.

**What the writers read** (`engine/guidance.rs`, `store/learning.rs`), all of it in use as soon as it is measured:

| Piece | From | Notes |
|---|---|---|
| Voice profile | his numbers (code) plus 6 to 8 lines by a `study` model, each checked against the numbers and his posts | rebuilt weekly or after 10 more measured posts |
| Examples | his top-quartile posts of the kind, the same topic and the newest first, with the post each answered; two ordinary ones; up to two that Asterick wrote and nobody saw | at most one older than 90 days |
| Style defaults | `voice::derive` over his posts | may relax a rule (emoji, capitals), never add a ban |
| Lessons from numbers | `store/lessons.rs`: a feature whose posts stand 20 points higher or lower among his own, 6 posts a side; and his record with each draft format (5 decided drafts) | one row per stable key, updated in place |
| Lessons from comparing posts | the study step (`engine/learn.rs`, `prompts/study.md`): one call over pairs (a post that did well beside one that did not, a draft he took beside one he turned down, his own words beside the draft he ignored); a lesson must hold in two pairs | at most 4 per kind |
| Lines from one decision | the micro-reflection (`engine/reflect.rs`), queued by every edit, rejection with a reason and own-written reply | scoped to the kind and format; a standing rule after two decisions |

Every line a model proposes passes the same gates in code (`reflect::line_refusal`): one line of 140 characters, no link, handle or never-mention term, about how the text reads, and never against a fixed safety rule. What he taught the writer is marked with `guard::learned` and reaches a cloud writer only while `learning_to_cloud` is on.

**The ledger** (`rule_ledger`, `GET /api/learning/ledger`). Every change, and every refused one, is a row with a plain sentence in `summary`, written by the server.

**A run** (`engine/learn.rs::run`, queued by `crates/server/src/learning_sync.rs`): measure, style defaults, lessons from numbers, tidy; then the voice profile if one is due; then the study step if at least 4 outcomes or decisions are new (or any, after a week). The two model steps are the only calls. With nothing new the run ends as `no_changes` and says so; nothing is ever `waiting`. Each run is a row of `learning_syncs` with a `summary`.

**The reviewer** (`engine/reviewer.rs`, `prompts/reviewer_pairs.md`, the `judge` route). It answers one question: of these two texts, which is the better post for this account. A call holds up to 6 pairs with no text in two of them, and above them up to 5 known texts of each kind with their outcome (drafts he took, drafts he turned down, posts in the top and bottom quarter of his own) and his record with each draft format. Every call is made twice, the second time with the two texts of each pair swapped, and an answer counts only when it is the same both times.

It is measured before it is trusted (`reviewer::calibrate`, the `learning.calibrate` task, weekly or after 8 new decisions and outcomes; `asterick calibrate --db <copy> [--learn] [--pick] [--judge <step>]` from the command line): each draft he took beside up to 6 he turned down, the outcome of both hidden. `Store::reviewer_calibration` is ready only while the newest measurement is under 21 days old, has 24 steady pairs or more and is right on 70% of them. How well it tells his best posts and replies from his weakest is measured too and reported beside that number; it does not decide.

Once ready, `reviewer::pick` chooses which passing draft the posts autopilot schedules. A new draft meets 3 drafts he took and 3 he turned down, one per call, beside 3 pairs whose answer is known; a call that gets fewer than 2 of those right is not counted. The draft's standing (`drafts.reviewer`) is the share it beat. It goes out when that is 75% or more over at least 4 steady answers.

### Comma

Comma (`comma/`, built with WXT) is a Chrome MV3 extension. Its service worker holds the WebSocket and runs the tools; its side panel is where you see callers, answer requests and press pause.

**Callers and owners.** Every request carries a `runId`. `ownerOf` in `comma/lib/agent-tabs.ts` turns it into an owner:

| Owner | Who | Tab | Gated? |
|---|---|---|---|
| `caller:asterick` | Asterick's chat and buttons | its own | yes, as an outside caller |
| `caller:asterick-auto` | Asterick's scheduled reads | its own, so a scheduled X read never moves the page a chat is reading | yes |
| `caller:<name>` | Any other program using `/v1/comma/call`; `client` is required (a missing or invalid name is a 400) | its own | yes; a new name raises a "New caller" card |
| `<run id>` | A job engine apply run | its own, in the Comma tab group | approvals come from the engine |
| `default` | Internal calls: live view, search, system | shared | no |

**Per-owner tabs and queues.**

- The tab registry is persisted in `chrome.storage.local` (up to 25 tabs), so it survives service worker and browser restarts. A closed tab is reopened at its last URL, in the background.
- `oneAtATime` runs one call at a time per owner; different owners run side by side. `web_search`, `linkedin_search`, `tabs_list` and `reload_extension` skip the queue because they never touch the owner's tab.
- The pause switch (`comma/lib/control.ts`) is checked before every call, for everything or for one owner. A paused call returns text telling the agent to stop and not retry.
- An outside caller's tabs stay open 10 minutes after its last call. `keep: false` on any call lets them close after 2 minutes (for the next 10). Every close Comma makes is logged with its reason (the last 50, in `storage.local`); `tabs_list` shows it beside a closed tab, and the reply of the call that reopens a tab that was gone says when and why it closed.

**Tools over `/v1/comma/call`** (`jobs/apps/api/src/app.ts`):

| Kind | Tools |
|---|---|
| Reading and moving | `read_page`, `read_article`, `find`, `get_page_text`, `inspect_design`, `tabs_list`, `navigate`, `open_tab`, `switch_tab`, `close_tab`, `scroll`, `read_console`, `screenshot` (with `region` to zoom; saved as a file, `image_path`), `video_frames`, `download`, `wait`, `x_read_timeline`, `web_search` |
| Acting | `click`, `type`, `key`, `form_input` |

Any other tool name is refused with 400. The engine's own runs can use more (`fill_form`, `select_option`, `upload_resume`, `linkedin_search`, `focus_tab`).

A call from an outside caller that tries to submit:

```mermaid
sequenceDiagram
  autonumber
  participant C as Caller (Asterick or another program)
  participant E as Job engine :8787
  participant B as Comma service worker
  participant P as Comma side panel
  participant T as The caller's tab

  C->>E: POST /v1/comma/call with tool, args, client
  E->>B: WebSocket tool request, runId caller:NAME
  B->>B: paused? then refuse
  B->>B: queue behind this owner's earlier calls
  alt reading tool
    B->>T: run the page script
    T-->>B: text
  else click, type, key or form_input
    B->>B: host on the allowed-sites list?
    opt host not allowed
      B->>P: raise a "site" request
      B-->>E: Refused, the user can allow this site
    end
    B->>T: type, key, form_input: password or card field?
    opt sensitive field
      B->>P: raise a "protected" request
      B-->>E: Refused, ask the user to fill it
    end
    opt the click or Enter would submit
      B->>P: raise a "submit" request with the button text
      P-->>B: Allow once, or 40 s pass
    end
    B->>T: trusted click or keys over CDP
    T-->>B: what changed
  end
  B-->>E: result with ok, text, image
  E-->>C: text and isError
```

The submit approval in detail (`comma/lib/requests.ts`):

- The caller's call is held for up to 40 s, inside the engine's 45 s bridge timeout.
- An approval is spent by the call it lets through.
- An approval that arrives after the caller gave up is kept for 2 minutes and used by the caller's retry of the same button.
- Requests expire after 30 minutes; a snooze hides one for 60 minutes.
- While the panel is closed, the toolbar badge shows the count and an OS notification names the caller (`comma/lib/attention.ts`).

**The X HTML fast path and its fallback** (`comma/lib/x-html.ts`, `comma/lib/tools.ts`):

```mermaid
flowchart TD
  Call["x_read_timeline with url and scrolls"] --> Turn{"Fewer than 3 reads<br/>already waiting?"}
  Turn -- no --> Busy["Refuse: too many X reads waiting"]
  Turn -- yes --> Space["Wait for the turn:<br/>one read every 30 s, all callers"]
  Space --> Fast{"Profile URL and<br/>scrolls of 1 or less?"}
  Fast -- yes --> Fetch["One credentialed GET of the page.<br/>Parse the server-rendered posts"]
  Fetch --> Ok{"Status 200, no login redirect,<br/>at least one post?"}
  Ok -- yes --> Html["Return posts, via html.<br/>No tab opened"]
  Ok -- no --> Miss["Record the reason<br/>as fast_path_miss"]
  Fast -- no --> Page
  Miss --> Page["Page reader: navigate the owner's tab,<br/>wait, wake the page"]
  Page --> Scroll["Up to 10 rounds: read, scroll,<br/>wait 1.8 to 3 s. Stop after 2 rounds<br/>with nothing new or at a wall"]
  Scroll --> Result["Return posts, via page"]
```

- Since Comma 0.5.1 each post also carries `images` (its own `pbs.twimg.com/media` URLs) and, for a quote, `quoted_handle`, `quoted_text` and `quoted_images`, read from the embedded copy by both the HTML path and the page reader, so a quote costs no extra read.
- The fast path covers `x.com/<handle>` and `x.com/<handle>/with_replies`. News ingest asks for `scrolls: 0`, so scheduled reads of watched accounts open no tab.
- Reply suggestions (a status URL) and the own-profile refresh (3 scrolls) use the page reader.
- A login wall or rate-limit notice comes back as `stopped_by_wall`; ingest treats it as a failed source and retries later.
- Asterick spaces its own X reads 32 s apart (`crates/core/src/bridge.rs`) so they do not queue inside the extension. Timeouts are layered: 150 s in the engine for an X read, 160 s in Asterick.

### Job Manager

The job engine is a pnpm workspace under `jobs/`:

| Package | Path | Role |
|---|---|---|
| API | `jobs/apps/api` | Hono server: discovery, jobs, runs, queue, vault, settings, bridge, model control, watchdog |
| AI | `jobs/packages/ai` | Model router (Groq and local), tool loop, browser agent, chat agent, memory, skills, scoring |
| Adapters | `jobs/packages/adapters` | ATS feeds, board detection, web search, safe fetch |
| Shared | `jobs/packages/shared` | Zod schemas for jobs, bridge messages, browser tools |
| Skills | `jobs/skills/*.md` | Site playbooks the agent loads on demand |

The Asterick UI reaches it through `/api/jobs/*`. For example the UI's `POST /api/jobs/discover` becomes `POST /v1/discover`.

**Discovery** (`Services.discover` in `jobs/apps/api/src/services.ts`):

```mermaid
flowchart TD
  Q["POST /v1/discover<br/>query, location, sources"] --> B{"Board sources<br/>wanted?"}
  B -- yes --> Boards["Boards: ATS APIs of known companies.<br/>greenhouse, lever, ashby, workday,<br/>smartrecruiters, recruitee, amazon, keka"]
  Boards --> Cache["Board cache: 45 min TTL,<br/>refreshed every 40 min,<br/>stale data served up to 24 h"]
  Q --> W{"web_search<br/>wanted?"}
  W -- yes --> Web["Web: search chain, then<br/>turn hits into postings and<br/>enrich the first 14"]
  Q --> L{"linkedin<br/>wanted?"}
  L -- yes --> LI["LinkedIn: one results page read by Comma<br/>in your signed-in browser,<br/>at most one every 45 s"]
  Web --> Chain["Search chain: SearXNG, DuckDuckGo,<br/>Brave with a key, then DuckDuckGo<br/>in a Comma background tab"]
  Cache --> Fit["Rule-based fit score<br/>against your profile"]
  Chain --> Fit
  LI --> Fit
  Fit --> Up["Upsert into jobs/data/store.json,<br/>deduped by job id"]
  Up --> Out["Jobs, stats, errors, cache age"]
```

- Jobs from boards come from the company's own ATS API, with real dates and no model tokens.
- Web search can also find new boards. A board joins the registry only after its ATS API answers.
- Shortlisted postings with under 250 characters of description are enriched, up to 15 per search.

**Apply runs** (`Services.startBrowserAgent`, `jobs/packages/ai/src/browser-agent.ts`):

```mermaid
stateDiagram-v2
  [*] --> queued: POST /v1/queue or POST /v1/agent/runs
  queued --> running: a slot is free and Comma is connected
  running --> waiting: approval, question, secret or human needed
  waiting --> running: you answer the interaction
  running --> done: the agent reports its status
  running --> failed: error
  running --> stopped: stop
  waiting --> stopped: stop
  queued --> stopped: stop
  done --> [*]
  failed --> [*]
  stopped --> [*]
```

- **Queue.** `RunQueue` (`jobs/apps/api/src/run-queue.ts`) starts runs while fewer than `agent.parallelRuns` are active. Two runs for the same job never overlap. The waiting list is saved to `jobs/data/queue.json` and restored on start; a run that was mid-flight is not resumed, because it would redo steps.
- **Tab.** Each run gets its own background tab, opened at the job URL. A run brings its tab to the front only when a human is needed.
- **Interactions.** Answered with `POST /v1/runs/{id}/interactions/{iid}`; a run is stopped with `POST /v1/runs/{id}/stop`. The kinds are `approval` (a submit), `question` (missing information), `secret` (username, password or OTP, sent only to the form) and `human` (CAPTCHA or login). The run is `waiting` until every open interaction is answered.
- **Events.** `GET /v1/runs/{id}/events?from=N` is an SSE stream that replays from `N` and sends a keepalive every 15 s. A run keeps its last 2,000 events.
- **Outcome.** A job moves to `APPLYING` when its run starts and to `APPLIED` when the final text reports `status: submitted`.
- **Model.** The router's modes are `groq`, `local`, `backup` (Groq first, local on a missing key or quota; the default) and `both`.

### System monitor

`crates/server/src/system/` answers "what is the machine doing" in two tiers, so that watching costs almost nothing.

| Tier | Runs | Source | Gives |
|---|---|---|---|
| Always on | from start | one `nvidia-smi -l 5` (`nvidia.rs`) | GPU percent, VRAM, temperature, power. The temperature also feeds the gate |
| On demand | every 2 s while a `/api/system/stream` client is connected; stops 10 s after the last one leaves | `sysinfo` for processes (`apps.rs`), Windows GPU performance counters over WMI on one thread (`counters.rs`), llama-server `/metrics` and `/slots` (`llama.rs`) | CPU, RAM, per-app GPU and VRAM, model state and speed |

- The Apps table pins four groups: Model (llama-server), Browser (Comma runs here), Asterick, and Job engine (node). It adds the 5 busiest others, re-ranked every 10 s, and one row for the rest.
- Model state is `generating`, `reading` (processing the prompt), `idle` or `stopped`. llama-server's own metrics include the job engine's traffic, which never passes through the gate.
- A source that fails is marked not ok with a reason and asked again after 60 s. Missing numbers are null, not zero.
- The view marks 93 °C and 98 °C, the watchdog's warn and stop temperatures.
- The screen is at `/settings#system` (`ui/src/screens/System.tsx`).

### UI

`ui/` is React 19 with Vite, React Router and TanStack Query. `npm run build` writes to `web/dist`, which Asterick serves. In development Vite proxies `/api` to `127.0.0.1:8790`.

| Route | Screen | Code |
|---|---|---|
| `/`, `/c/:id` | Chat | `ui/src/chat` |
| `/x` | X Manager Replies: his live posts, fresh posts to reply under, and a pasted link | `ui/src/x/Replies.tsx` |
| `/x/drafts`, `/x/activity`, `/x/setup` | Draft queue with news to draft from; autopilot switches, medians and posts; what it learned and the watched accounts | `ui/src/x` |
| `/skills`, `/projects` | The skill library; projects, the Now building note and the build-in-public series | `ui/src/skills`, `ui/src/projects` |
| `/jobs` | Job Manager queue: what needs you, approvals, jobs to decide | `ui/src/jobs/QueuePage.tsx` |
| `/jobs/jobs`, `/jobs/tracker`, `/jobs/runs`, `/jobs/profile` | Jobs, tracker, runs, profile (editable, with resume upload) | `ui/src/jobs` |
| `/settings`, `#system`, `#phone`, `#never-mention` | Providers: routes and quota; local model and System; phone access; never-mention terms | `ui/src/screens` |

Old paths (`/inbox`, `/x/queue`, `/x/replies`, `/x/autopilot`, `/x/performance`, `/x/learned`, `/jobs/queue`, `/jobs/learned`) redirect.

- `useServerEvents` (`ui/src/shell/serverEvents.ts`) holds one `EventSource` on `/api/events`. A `feed` event invalidates the matching queries, a `learning` event refreshes rules and sync status, a `gate` event updates the queue that chat and System show, and a `task` event updates the open tasks. `WorkingOn` (`ui/src/shell/WorkingOn.tsx`) shows them in the sidebar footer, with "Checking X…" for posts and replies being looked for.
- Ctrl+K opens the command palette. G then X, J or I jumps to X Manager, Job Manager or what needs you in the Job Manager.
- The design system and layout rules are in `docs/design/ui-spec.md`.

## Data

Asterick's state is one SQLite file, `data/asterick.sqlite`, in WAL mode with foreign keys on. One connection sits behind a mutex and is used only from blocking tasks, which gives a single writer by construction. Migrations are the 23 files in `crates/core/migrations/`, applied in order and tracked with `PRAGMA user_version`.

```mermaid
erDiagram
  sessions ||--o{ messages : "has"
  stories ||--o{ news_items : "covered by"
  stories ||--o{ drafts : "drafted as"
  drafts ||--o{ draft_events : "decided in"
  draft_events ||--o{ rule_evidence : "supports"
  rules ||--o{ rule_evidence : "backed by"
  posts ||--o{ metric_snapshots : "measured in"
  posts |o--o{ drafts : "post_id"
  posts |o--o{ reply_suggestions : "sent as"

  sessions {
    INTEGER id PK
    TEXT kind "chat or x_manager, one x_manager at most"
    TEXT created_at
  }
  messages {
    INTEGER session_id PK, FK
    INTEGER seq PK
    TEXT body "one message as JSON, append-only"
    TEXT created_at
  }
  stories {
    INTEGER id PK
    TEXT title
    TEXT first_seen_at
    TEXT processed_at "set once the engine handled it"
    TEXT engine_note "why it wrote nothing"
  }
  news_items {
    INTEGER id PK
    INTEGER story_id FK
    TEXT source
    TEXT url UK
    TEXT title
    TEXT summary
    INTEGER points "Hacker News only"
  }
  drafts {
    INTEGER id PK
    TEXT text
    TEXT hook_type
    TEXT status "proposed, approved, rejected, posted"
    INTEGER story_id FK
    REAL score
    TEXT review_note
    TEXT media_kind
    TEXT media_query
    TEXT approved_at
    TEXT expired_at
    TEXT post_id FK
  }
  draft_events {
    INTEGER id PK
    INTEGER draft_id FK
    TEXT kind "approved, edited, rejected, posted"
    TEXT original_text
    TEXT final_text
    TEXT reason
  }
  rules {
    INTEGER id PK
    TEXT file "style or lessons"
    TEXT text "140 characters at most"
    TEXT status "candidate, active, retired"
    TEXT origin "user, review, stats"
    TEXT activated_at
    TEXT updated_at
  }
  rule_evidence {
    INTEGER rule_id PK, FK
    INTEGER event_id PK, FK
  }
  posts {
    TEXT id PK "X status id"
    TEXT handle
    TEXT text
    TEXT created_at
    TEXT media_type
    INTEGER is_reply
    TEXT reply_to_id
    TEXT reply_to_handle
  }
  metric_snapshots {
    TEXT post_id FK
    TEXT captured_at
    INTEGER views
    INTEGER likes
    INTEGER replies
    INTEGER reposts
    INTEGER bookmarks
    INTEGER followers_at
  }
  reply_suggestions {
    INTEGER id PK
    TEXT parent_id "the post answered"
    TEXT kind
    TEXT text
    TEXT post_id FK "set when you sent it"
  }
  feed_items {
    INTEGER id PK
    TEXT kind "news, draft, performance, learned"
    TEXT ref_id "id in the table named by kind"
    TEXT created_at
  }
  learning_runs {
    INTEGER id PK
    INTEGER last_event_id "the review cursor"
    TEXT ran_at
  }
  learning_syncs {
    INTEGER id PK
    TEXT trigger "auto or manual"
    TEXT outcome "learned, no_changes, waiting, failed"
    INTEGER reviewed
    INTEGER rules_added
    INTEGER rules_promoted
    INTEGER rules_retired
    TEXT error
  }
  settings {
    TEXT key PK
    TEXT value
    TEXT updated_at
  }
```

Notes on the schema:

- `messages` is an append-only event log. The context sent to a model is rendered from it and never edits it.
- `metric_snapshots` gets one row per post per read, so each post builds a view curve. Counts are null when X did not show them.
- `feed_items` is the X Manager stream. Code writes it, so it costs no tokens and never overflows a context window. A story joins the stream only when it comes from a watched X account or has 150 or more Hacker News points.
- A draft becomes `posted` when the checker finds its post, or when you say so (`store/attempts.rs`). `post_attempts` holds one row per press of Post: its schedule, any possible match, and the post it settled on. An attempt without a draft is a reply sent from a suggestion; `reply_candidates.state` is `open`, `suggested`, `quoted`, `replied` or `dismissed`.
- `tasks` holds the durable tasks described under [Durable tasks](#durable-tasks).

The job engine keeps its state as files under `jobs/data/` (git-ignored). Each file is created when it is first needed; `vault.json` appears with the first saved login:

| File | Holds |
|---|---|
| `store.json` | Profile, resume text, jobs, company boards. Atomic writes through a queue (`jobs/apps/api/src/store.ts`) |
| `settings.json` | Model routing, search keys, agent mode, parallel runs |
| `vault.json` | Encrypted logins |
| `queue.json` | Apply runs waiting to start |
| `board-cache.json` | Cached ATS postings |
| `memory/` | `MEMORY.md` and per-chat notes |
| `remote.json` | Phone pairing code and session hashes |
| `llama-<preset>.log` | llama-server output |

Comma keeps its state in `chrome.storage.local`: agent tabs, callers, allowed sites, requests, the pause switch and run labels.

## Model and GPU

Asterick talks to any OpenAI-compatible endpoint (`[model]` in `asterick.toml`). With `thinking = false` the client sends `chat_template_kwargs: {enable_thinking: false}`, because GLM and Qwen otherwise spend output tokens on hidden reasoning. `[model]` is the local model. Gemini and Groq are set up under `[providers]` and `[routing]` (see [Model providers](#model-providers)). Secrets are never in the file; it names the environment variable, and a provider without its variable is simply left out of every route.

**llama.cpp presets** (`jobs/apps/api/src/local-llm.ts`). The measured numbers are from the comments in that file, taken with llama-bench on this laptop:

| Preset | Model | Context | Key flags | Measured | Free RAM needed |
|---|---|---|---|---|---|
| `glm` | GLM-4.7-Flash UD-Q4_K_XL | 16K | `--n-cpu-moe 19 -t 8 -ub 1024` | About 42 tok/s in use. Bench at 18 CPU expert layers, 8 threads, ubatch 1024: 656 tok/s prompt, 37.8 tok/s generation. At 21 layers, 24 threads, ubatch 512: 427 and 31.9. 19 layers keeps about 1 GB of VRAM free for the 16K KV cache | 9 GB |
| `glm-gentle` | same | 16K | `--n-cpu-moe 21 -t 6 -tb 6 -b 256 -ub 256` | Slower, far less combined CPU and GPU load. Not benchmarked in the file | 9 GB |
| `glm-long` | same | 32K | `--n-cpu-moe 23 -t 8 -ub 1024` | About 21 tok/s. At 23 layers it uses 11.1 GB of VRAM and reads 24K tokens at 570 tok/s; at 20 it spilled into shared memory and read at 66 to 372 tok/s | 12 GB |
| `gemma` | Gemma 4 26B with vision projector | 16K | `--n-cpu-moe 14 --mmproj …` | About 49 tok/s; sees screenshots | 9 GB |

Flags shared by every preset, and why:

| Flag | Reason |
|---|---|
| `-ngl 99` | All layers on the GPU; `--n-cpu-moe` moves that many expert layers back to the CPU |
| `-np 1` | One slot, so the prompt cache is not evicted between turns |
| `--cache-ram 0 --ctx-checkpoints 1` | The defaults keep up to 8 GB of prompt cache and 8 checkpoints in system RAM, wasted for one user |
| `-ctk q8_0 -ctv q8_0 -fa on` | Quantised KV cache and flash attention, to fit the context in VRAM |
| `--metrics` | Lets the System view read speed and queue length |
| `--no-reasoning-preserve` (GLM) | Old reasoning does not eat the context |
| `--jinja --host 127.0.0.1 --port 8080` | Chat template support; loopback only |

Starting a preset stops any running llama-server first. The model directory is `LOCAL_AI_DIR`, `D:\AI` by default. The model is never started automatically unless `llm.local.autoStart` is on in the job engine's settings.

**The watchdog** (`jobs/apps/api/src/watchdog.ts`) polls every 3 s:

| Signal | Warn | Danger |
|---|---|---|
| Free RAM | under 5 GB | under 2.5 GB |
| Windows commit headroom | | under 3 GB |
| GPU memory | over 98% used | |
| GPU temperature | 93 °C | 98 °C |

- **Danger:** kills `llama-server.exe` and stops every apply run, then holds off for 15 s. The last 20 actions are listed at `GET /v1/system/resources`.
- **Warn:** background board refreshes skip their turn, and `POST /v1/local/start` is refused.
- **Before a start:** `canStart` requires the preset's RAM on top of the 5 GB warn margin.
- Every limit has an environment override, such as `WATCHDOG_GPU_TEMP_DANGER_C`.

Heat is handled in three layers: the gate's pauses grow with temperature, the engine drafts one story per run, and the watchdog stops the model before the hardware protects itself.

## Running it

Requirements: Rust (stable, edition 2024), Node 22 or newer with pnpm, Chrome or Edge, and for the local model an NVIDIA GPU with llama.cpp under `D:\AI` (or `LOCAL_AI_DIR`).

1. **Job engine**, on `:8787`:
   ```sh
   cd jobs && pnpm install && pnpm --filter @asterick/api dev
   ```
2. **Comma**:
   ```sh
   cd comma && pnpm install && pnpm build
   ```
   In `chrome://extensions`, turn on Developer mode and load `comma/.output/chrome-mv3` unpacked. The service worker connects to `ws://127.0.0.1:8787/v1/bridge` on its own and retries every minute.
3. **Model**, on `:8080`:
   ```sh
   curl -X POST http://127.0.0.1:8787/v1/local/start -H "x-asterick: 1" -H "content-type: application/json" -d '{"preset":"glm"}'
   ```
   Loading takes two to three minutes. Stop it with `POST /v1/local/stop`. Both are also buttons under Settings, Local model.
4. **Asterick**, on `:8790`:
   ```sh
   cd ui && npm install && npm run build   # builds the UI into web/dist
   cd .. && cargo run --release            # serves http://127.0.0.1:8790
   ```
   `cargo run --release -- path/to/other.toml` uses another config file.

For UI work, run `npm run dev` in `ui/` next to a running server; Vite proxies `/api`.

The two status dots in the sidebar come from `GET /api/status`: the model answers `GET {base_url}/models`, and Comma answers a `tabs_list` call.

**Phone access** is Asterick's own UI on `:8790` behind a Cloudflare quick tunnel. Turn it on under Settings, Phone access: the job engine (`jobs/apps/api/src/remote.ts`) starts `cloudflared` pointed at `http://127.0.0.1:8790` and shows the link and an 8-character pairing code. Install the client once with `winget install Cloudflare.cloudflared`.

- A request is a phone's when it carries Cloudflare's headers or a host that is not loopback (`crates/server/src/remote.rs`). Requests from this machine are not touched.
- A phone loads the app, enters the code on the pairing page, and gets an `asterick_session` cookie (HttpOnly, Secure, SameSite Strict, 30 days). Asterick asks the job engine whether the token is good on every request, so turning phone access off or choosing "New code, sign phones out" takes effect at once. Eight wrong codes in ten minutes lock the form.
- A paired phone sees the X queue, fresh posts, job approvals and runs (`ui/src/phone`). It can call only `/api/drafts`, `/api/replies/candidates`, `/api/replies/attempts`, `/api/replies/compose`, `/api/engine/next`, `/api/events`, `/api/status`, `GET /api/tasks`, and `/api/jobs/*` except `vault`, `comma`, `local`, `extension`, `bridge`, `system`, `remote`, `test` and writes to `settings`. Everything else answers 403 `LOCAL_ONLY`, including model start and stop, Comma calls, the system view and the tunnel's own controls.
- If the job engine is down, phone requests answer 503: access fails closed.

**Practice forms.** Set `ASTERICK_TEST_PAGES=1` before starting the job engine to serve the four practice application forms under `/test/`. They are off otherwise.

**Environment names.** The job engine reads `ASTERICK_DATA_DIR` and `ASTERICK_NO_WARM`.

## Repository layout

```
asterick.toml            configuration; secrets only by environment variable name
Cargo.toml               workspace, shared dependency versions and lints
crates/
  core/                  no HTTP, no config, no environment
    src/agent.rs         the agent loop
    src/context.rs       context rendering from the append-only log
    src/bridge.rs        client for Comma through /v1/comma/call
    src/model/           chat types, OpenAI client, GPU gate
    src/providers/       Gemini client, the router, the privacy guard, limits and the provider's day
    src/tools/           tools the model can call
    src/engine/          news, rank, material, write, checks, review, verify, media, reply, learn, authors, backlog, dedupe, pipeline, seen
    src/xlab/            profile reads, state brief, publish, the post checker and matcher
    src/tasks/           the task runner, its three workers, and the handlers X Manager registers
    src/store/           SQLite: sessions, news, drafts, attempts, tasks, authors, projects, feed, learning, stats, sync
    src/ability.rs       what an ability provides: tools, prompt, loops, task handlers
    src/projects.rs      reading a repository's commit subjects
    src/skills.rs        the skill library
    migrations/          0001 to 0023
    prompts/             writer, reviewer, revise, verify, verify_replies, media, reply, learn, x_manager, profile, gifs.tsv
  server/
    src/main.rs          wiring: config, store, loops, agents, router; `asterick bench providers`
    src/bench.rs         the provider comparison
    src/routes.rs        chat, draft, engine, learning, task and system routes, and SSE
    src/replies.rs       reply loop, watched accounts, fresh posts, reply attempts
    src/knowledge.rs     skills, projects, Now building, never-mention, backlog
    src/abilities/       the X Manager and Job Manager abilities and the agents built from them
    src/scheduler.rs     the loops: ingest, engine, build in public, own profile, post checker, replies, projects
    src/learning_sync.rs learning runs, their schedule, and the `learning.sync` task
    src/jobs_proxy.rs    /api/jobs/* to the job engine
    src/system/          nvidia-smi, WMI counters, processes, llama metrics
    src/config.rs        asterick.toml, unknown fields rejected
ui/                      React 19 + Vite, built into web/dist
  src/chat  src/x  src/jobs  src/screens  src/shell  src/ui
  src/components  src/projects  src/skills  src/phone
jobs/                    the job engine, a pnpm workspace (TypeScript)
  apps/api/              Hono API on :8787
  packages/              adapters, ai, shared (published as @asterick/*)
  skills/                site playbooks
comma/                   the Chrome MV3 extension (WXT)
  entrypoints/           background.ts, sidepanel
  lib/                   tools, tabs, callers, requests, control, x-html
docs/
  architecture.svg       the graphic at the top of this file
  design/                README.md index; live designs at the top, built ones in archive/
data/                    asterick.sqlite (git-ignored)
web/dist/                the built UI (git-ignored)
```

## Development rules

Checks, as CI would run them:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd ui && npm run build        # tsc --noEmit, then vite build
cd comma && pnpm typecheck && pnpm test
cd jobs && pnpm typecheck && pnpm test
```

Lints are set once in the workspace `Cargo.toml`:

- `unsafe_code = "forbid"`.
- Clippy `all` is denied, `pedantic` warns, and `unwrap_used` and `expect_used` are denied outside tests (`clippy.toml`).
- Every public fallible function returns a module error enum (`thiserror`) whose variants name the failure modes.

Rules the code follows; keep them when you change it:

1. **Core stays hostable.** `crates/core` gets no HTTP server, no config reading and no environment access.
2. **The log is append-only.** Change what the model sees in `context.rs`, never by editing `messages`.
3. **Keep the prompt prefix stable.** Anything that changes per turn goes in the note, which is sent last.
4. **Every model call names its lane and label.** Chat is `interactive`, a pressed button is `user`, a loop is `background`. Use `Labelled` for code that does not build its own request.
5. **Release the model before running tools.**
6. **One write, one transaction.** Loops need no shutdown handling because stopping mid-loop loses at most the fetch in flight.
7. **Approval stays in the types.** Do not add a second constructor for `ApprovedDraft`, a second approving route, or a tool that approves or publishes.
8. **Code decides, the model proposes.** House rules, score gates, claim evidence and rule changes are all checked in code after the model answers.
9. **Config is strict.** Every config struct has `deny_unknown_fields`; a typo in `asterick.toml` fails at start.
10. **Only the Comma side panel grants access.** The allow list, pause and approvals must stay out of reach of anything that talks to the API.
11. **X reads stay slow.** One read every 30 s, read-only, and no burst.
12. **Long work is a task.** A route validates, queues and answers; a handler never runs inside a request, and its result commits with its end.

Prompts are files under `crates/core/prompts/`, compiled in with `include_str!`. The GIF list in `gifs.tsv` is both the writer's menu and the allow-list in code, so the two cannot drift apart.

## Roadmap

These are open items visible in the code and the design docs, not promises.

| Item | State today | Source |
|---|---|---|
| Route the job engine's model traffic through the gate | A job run can hold the model while a chat waits | `docs/design/archive/learning-and-system.md` |
| Watchdog without a process per tick | It starts `nvidia-smi` and PowerShell every 3 s | `docs/design/archive/learning-and-system.md`, build step 9 |
| Job learning | `/jobs/learned` is an empty state | `ui/src/jobs/JobsLearned.tsx` |
| Desktop shell | Core is already free of HTTP and config for this | `crates/core/src/lib.rs` |
| A database for the job engine | A JSON file with atomic writes, written to be swapped without touching callers | `jobs/apps/api/src/store.ts` |
