# Architecture review, unused-code audit and Docker verdict

Design and audit only. Nothing was deleted or changed. Companion to `jobs.md` (durable tasks, the BullMQ answer).

## Contents

1. [How this was checked](#1-how-this-was-checked)
2. [Where the seams are wrong](#2-where-the-seams-are-wrong)
3. [Target shape](#3-target-shape)
4. [Changes, ranked by value for effort](#4-changes-ranked-by-value-for-effort)
5. [Docker: no](#5-docker-no)
6. [Unused and leftover: safe to delete](#6-unused-and-leftover-safe-to-delete)
7. [Unused and leftover: needs a decision](#7-unused-and-leftover-needs-a-decision)
8. [Stale documentation](#8-stale-documentation)
9. [Not checked](#9-not-checked)

## 1. How this was checked

On 2026-12-11 and 12, read-only:

- `cargo check --workspace --locked`: 0 warnings, so rustc sees no private dead code.
- `npx knip` in `ui/`, `jobs/`, `comma/` and `C:\coding\vider`. Each ran to the end.
- Grep for callers: every `.route(` against `ui/src`, `jobs/`, `comma/`; every table and column in the 17 migrations against the SQL strings in `crates/`; every `@applyer/*` package against all imports; every Comma tool name against its callers.
- This machine: Docker is not installed. WSL2 has one stopped Ubuntu distribution and no `.wslconfig`. 31.4 GB RAM.

Two helper agents gathered the evidence. The claims that carry a deletion were then re-checked by hand: the three unimported `jobs` packages, `comma/lib/permission.ts` and `sites.ts`, `read_console`, the `usage` table, `api.stories`, the `/dev/ui` route and the Comma footer link.

## 2. Where the seams are wrong

The Rust side is in good shape: one store with one writer, one gate, strict config, abilities as the unit of extension, no dead modules. The problems are at the edges between processes.

**1. Platform services live inside one ability's sidecar.** The job engine (`jobs/apps/api`) is the Job Manager's backend, and also:

| Service | File | Who else needs it |
|---|---|---|
| The WebSocket hub Comma connects to | `app.ts`, `/v1/bridge`, `/v1/comma/call` | Every X read, reply thread, composer and web search Asterick makes (`crates/core/src/bridge.rs`) |
| The model launcher | `local-llm.ts` | Everything |
| The RAM and heat watchdog | `watchdog.ts` | Everything |

So the X Manager cannot read X unless the Job Manager's process is up, and the thing that protects the laptop is a Node process that starts `nvidia-smi` and PowerShell every 3 s, while Rust already holds one long-lived `nvidia-smi -l 5` and `sysinfo` (`crates/server/src/system/`).

**2. Half the model traffic skips the gate.** The job engine calls llama-server directly. A job run can hold the one slot while a chat waits, and it gets none of the temperature pauses. The gate is the right design; it only covers one of its two clients. The README already lists this as open.

**3. Long work is bound to the request.** Covered in `jobs.md`.

**4. Two UIs for the job engine.** `ui/src/jobs/*` is the one in use. `jobs/apps/web` (Next.js, 3,055 lines plus 888 of CSS) is the old Applyer UI. Nothing in "Running it" starts it. It is kept alive by four things only it has:

- phone access: `remote.ts` tunnels port 3100, so **phone access is broken today** unless `apps/web` is started by hand;
- the only screens for starting and stopping the model, writing settings, editing the profile and uploading a resume, the vault, email alerts and the job-engine chat;
- Comma's "Open Asterick" button, which still opens `http://localhost:3100` (`comma/entrypoints/sidepanel/Footer.tsx:25`). That is a bug: Asterick is on 8790.
- the Docker files.

**5. Scaffolding from a product that was never built.** `jobs/packages/db` is a Postgres schema with no driver and no connection. `jobs/apps/worker` is two pure functions, not a worker. `jobs/packages/engine` is 92 lines nothing imports. `docker-compose.yml` was written and never run (`jobs/docs/handoff.md:79`). They describe a hosted, multi-service Applyer. Asterick is a local, single-user workbench.

**6. Module cycles inside `crates/core`.** `store` imports `xlab::checker` constants, `xlab::publish` and `xlab::verify`; `xlab` imports `store`. `store` and `engine` import each other. `bridge` imports `store` and `xlab`. It compiles because it is one crate, and it costs little today. It will cost when a second ability brings its own tables. Two files have outgrown their names: `store/authors.rs` (1,456 lines) and `store/attempts.rs` (1,103).

**What is right and should not be touched:**

- The sidecar boundary itself. The job engine is about 9,000 lines of working TypeScript with eight ATS adapters. Rewriting it in Rust buys nothing.
- Vider as its own repository behind one command. Asterick has no code for it yet; when it does, a render is a `media.render` task (`jobs.md`).
- `crates/core` free of HTTP and config.
- SQLite with one connection.

## 3. Target shape

```mermaid
flowchart LR
  subgraph Browser
    UI["Asterick UI<br/>desktop and phone layouts"]
    Comma
  end
  subgraph Asterick["Asterick, Rust, :8790: the platform"]
    API["Routes, SSE"]
    Tasks["Tasks"]
    Gate["GPU gate<br/>all model traffic"]
    Guard["Model launcher<br/>and watchdog"]
    Hub["Comma hub"]
    DB[("SQLite")]
  end
  subgraph Jobs["Job engine, Node, :8787: one ability"]
    JAPI["Discovery, runs, profile"]
  end
  Vider["Vider CLI<br/>a process per render"]
  Llama["llama-server :8080"]

  UI --> API
  Comma <--> Hub
  API --> Tasks --> Gate --> Llama
  Guard --> Llama
  JAPI -- "model calls, lane: background" --> Gate
  JAPI -- "browser tools" --> Hub
  API -- "proxy /api/jobs" --> JAPI
  Tasks --> Vider
```

One rule decides where a thing goes: **if two abilities need it, or the laptop's safety depends on it, it belongs to Asterick. If only the Job Manager needs it, it stays in the job engine.**

## 4. Changes, ranked by value for effort

| # | Change | Value | Effort | Notes |
|---|---|---|---|---|
| 1 | **Delete the dead scaffolding and fix the footer link** (sections 6 and 8) | Less to read, a truthful README, one real bug fixed | An hour | No behaviour changes |
| 2 | **Durable tasks and reply verification** (`jobs.md`) | Fixes both user complaints | About 10 build steps | The base for 5 and for Vider |
| 3 | **All model traffic through the gate.** Asterick serves an OpenAI-compatible `POST /api/model/v1/chat/completions` that takes a gate slot (lane from a header, `background` by default, label "Job run: <company>") and streams llama-server's answer through. The job engine's local base URL points at it | Chat no longer waits blind behind a job run; job runs get the heat pauses; the System view shows one queue | Small: one streaming route, one setting in the job engine | Groq traffic does not pass through. Two parallel apply runs will take turns on the local model, which is what the single slot does to them already |
| 4 | **Retire `jobs/apps/web`.** Move what only it has into Asterick's UI: model start and stop with presets, settings, profile editing and resume upload, vault list. Point the tunnel at 8790 with the phone layout from `ui-spec.md` section 6, keeping the pairing code and the deny list | One UI, one design system; phone access works again; Next.js, `packages/ui`, 4,000 lines and a process go | Medium to large. The screens are simple; the remote auth must move with care | Needs the user's decision on phone access (section 7). Email alerts and the job-engine chat need a yes or no too |
| 5 | **Move the watchdog and the model launcher into Rust**, then the Comma hub | The process that guards the GPU is the one that is always running; no process spawn every 3 s; the X Manager no longer needs the job engine | Watchdog and launcher: medium, the signals are already in `system/`. Hub: medium to large (allow list, approvals, the deny rules for remote requests) | Do the watchdog and launcher first. Move the hub only when something forces it |

Smaller, do when the file is open anyway:

- **Break the `store` and `xlab` cycle.** `PublishMode`, the check schedule constants and `verify` types move under `store` or a leaf `domain` module, so `store` imports nothing above it. Split `store/authors.rs` into authors, candidates and pruning.
- **One helper each** for the status id of an X link (`engine/reply.rs:261` and `xlab/publish.rs:233` disagree on `http` and `www`), `INTENT_URL` (defined twice), the 32 s read gap (`checker.rs:34` and `bridge.rs:40`) and `https://x.com/{handle}` (hand-built in 8 places).
- **Loops become timers** once tasks exist; `scheduler.rs` shrinks to the three loops that stay.
- **The job engine's `board-cache.json` is 116 MB in one file.** How it is read and written was not checked. If it is parsed whole, it is a memory spike on a machine where free RAM decides whether the model lives. Worth one look.

Not recommended:

- Rewriting the job engine in Rust, or merging Vider into this repository.
- A database for the job engine now. The JSON store works for one user; revisit only if the board cache turns out to be the memory problem.
- Any message broker.

## 5. Docker: no

**Verdict: nothing in Asterick should run in Docker on this laptop. Keep native processes. Delete or shelve the Docker files (section 7).**

| Candidate | Verdict | Why |
|---|---|---|
| Job engine | No | Its job on this machine is to control the host: it runs `taskkill` and spawns `llama-server.exe`, reads `nvidia-smi` and the Windows commit charge through PowerShell, and is the WebSocket end Comma dials on `127.0.0.1:8787`. A container can do none of the first three. The compose file admits it: it sets `LOCAL_LLM_CONTROL: host` and leaves the model and the watchdog on Windows, so the container would hold the part that needs no isolation and lose the part that keeps the laptop safe |
| Redis and BullMQ | No | Nothing uses them. No `bullmq`, `ioredis`, `redis` or `pg` is in any `package.json` or import. The queue answer is a SQLite table (`jobs.md`) |
| SearXNG | No | It already runs natively from a Python venv (`jobs/tools/start-searxng.cmd`, `settings.json` points at `127.0.0.1:8888`). It is optional anyway: the search chain falls through to DuckDuckGo, Brave and a Comma tab |

The reason that settles it is memory:

- Docker Desktop on Windows runs a WSL2 virtual machine. With no `.wslconfig`, as here, WSL2 may take up to half the RAM, about 15.7 GB, and it gives memory back slowly.
- The `glm` preset needs 9 GB free to start. The watchdog warns under 5 GB free and kills the model under 2.5 GB. Memory pressure already kills the model.
- A VM that holds even 2 to 4 GB for a Node server and a search proxy is spent from exactly that margin, to isolate two small processes that have nothing to be isolated from.

Also: Docker is not installed, and the compose file has never been run. GLM must use the GPU natively in every version of the plan, so Docker could never hold the whole system; it would only add a second way to start half of it.

Revisit only if Asterick moves to a server with no GPU work on it.

## 6. Unused and leftover: safe to delete

Nothing references these, and removing them changes no feature.

| Path | Evidence |
|---|---|
| `jobs/apps/worker/` | 27 lines, two pure functions. `@applyer/worker` appears only in its own `package.json` |
| `jobs/packages/db/` | A drizzle `pg-core` schema with no driver and no connection. `@applyer/db` appears only in its own `package.json` |
| `jobs/packages/engine/` | 92 lines. `@applyer/engine` appears only in its own `package.json`. `jobs/docs/handoff.md:125` already calls these three "unused scaffold packages" |
| the `COPY` lines for those three in `jobs/apps/api/Dockerfile` and `jobs/apps/web/Dockerfile` | Go with them, then refresh `jobs/pnpm-lock.yaml` |
| `"extension"` script in `jobs/package.json` | Filters `@applyer/extension`, which no longer exists; the extension is `comma/` |
| `jobs/apps/web/tsconfig.tsbuildinfo` | A 174 KB build artefact tracked in git. Untrack and ignore |
| `comma/lib/permission.ts`, `comma/lib/sites.ts` | knip: unused files. `sites.ts` is imported only by `permission.ts`; nothing imports `permission.ts` |
| the tool name `read_console` | In the schema (`jobs/packages/shared/src/agent.ts`), the `/v1/comma/call` allow list (`app.ts:252`) and `ai/src/loop.ts:136`, with no `case` in `comma/lib/tools.ts`. Calling it answers "not supported" |
| `isThisWeek` in `ui/src/jobs/hooks.ts:69` | Only its definition matches |
| `api.stories` in `ui/src/api.ts:412` | No caller. The route is a separate question (section 7) |
| `Scores::risky` and `RISK_FLAG` in `crates/core/src/engine/review.rs:67`, `:22` | Used only by test assertions |
| Extra `export` keywords | knip lists 9 in `ui/`, 11 in `jobs/`, 9 in `comma/`. Drop the keyword, keep the code. Not each one was re-checked |
| `@vider/diagram` in `C:\coding\vider\apps\cli\package.json` | Only `packages/core` imports it |
| `C:\coding\vider\.scratch\` | 27 ignored files, 3.9 MB, still named for the old "tilde" |
| Old logs in `jobs/data/` (git-ignored): `web.log`, `api.log`, `searxng.log`, `crawl-boards.log`, `import-boards.log`, `eval-groq.log`, `context-ladder.out`, `llama-glm-gentle.log`, `llama-glm-cool.log`, `llama-glm128k.log`, `llama-ladder.log` | Not written by the current code paths. Keep `llama-glm.log`, which is live |

Fix, not delete: `comma/entrypoints/sidepanel/Footer.tsx:25` should open `http://127.0.0.1:8790`.

## 7. Unused and leftover: needs a decision

| Item | What is known | The question |
|---|---|---|
| `jobs/apps/web/`, with `jobs/packages/ui/`, `remote.ts`, `/v1/remote/*`, `jobs/docs/design-spec.md`, `apps/web/style.md` | Not started by the documented run steps. It is the phone view and the only UI for model control, settings, profile editing, vault, alerts and the job-engine chat | Do you use phone access? If yes: change 4 moves it to Asterick's UI. If no: delete `apps/web` and `remote.ts` now and move only model control and profile editing. Recommended either way: the phone view belongs in Asterick's UI |
| Docker: `jobs/docker-compose.yml`, both `Dockerfile`s, `jobs/.dockerignore`, `jobs/tools/searxng-docker-settings.yml`, the `docker:*` scripts, and the env branches `REMOTE_EXTERNAL`, `API_INTERNAL_HOST`, `LOCAL_LLM_CONTROL`, `SEARXNG_INTERNAL_URL` | Written, never run. Section 5 | Recommended: delete |
| Routes no UI calls: `GET /api/stories`, `POST /api/drafts`, `DELETE /api/learning/rules/{id}` | Each has a handler and a README row; `api.ts` never calls them. `Store::delete_rule` has no other caller | Keep as API for scripts, or remove. Recommended: remove `stories` and `DELETE rules`; keep `POST /api/drafts` only if you write drafts by hand through curl |
| Developer endpoints: `GET /api/drafts/verify/preview`, `POST /api/drafts/{id}/verify?dry_run=true` | Documented in `queue-and-post-verify.md` as the no-post live test. Sole callers of `checker::preview` and `checker::rehearse` | Recommended: keep; they are how verification is tested without posting |
| `/dev/ui` (`ui/src/dev/DevUi.tsx`, 180 lines) | Routed in production with no dev guard; linked from nowhere | Keep as a component gallery, or guard with `import.meta.env.DEV` |
| `/test/*` fixture pages in the job engine (`test-form.ts`, `test-easy-apply.ts`, `test-lever-like.ts`, `test-real-like.ts`) | Mounted in the live server (`app.ts:30-33`) | Mount only when an env flag is set |
| Seven manual scripts in `jobs/scripts/` (`compare-models`, `eval-agent`, `measure-prompt-size`, `real-apply-dryrun`, `test-easy-apply-flow`, `test-lever-like-flow`, `test-phone-polling`) | knip: unused files. Three are mentioned nowhere | Keep the ones you still run |
| The Comma tool `inspect_design` | Implemented and on the allow list; no caller in this repository | It may be called from outside through `/v1/comma/call`. Keep if so |
| Table `usage` | Written on every chat turn (`store/sessions.rs:94`), never read | Show tokens per session somewhere, or stop recording |
| Write-only columns: `posts.source`, `metric_snapshots.bookmarks`, `news_items.published_at` and `fetched_at`, `learning_runs.ran_at`, `post_attempts.similarity` | Inserted or updated, never selected | Leave them; dropping a column costs a migration and saves nothing. `post_attempts.similarity` should be read: show it on a "possible" match |
| The Applyer name on the wire | Header `x-applyer` (36 places: `bridge.rs`, `jobs_proxy.rs`, `comma/lib/api.ts`, `app.ts`), cookie `applyer_session`, bridge hello `applyer-extension`, env vars `APPLYER_*`, Comma storage keys `applyerAgentTabs`, `applyerAllowedSites`, `applyerBridge`, package scope `@applyer/*` | One coordinated rename. Accept both header names for one release; migrate the three storage keys or the allow list is lost. Any outside caller of `/v1/comma/call` must change too |
| `jobs/docs/handoff.md` | 152 lines about `apps/extension`, port 3100 and a Docker checklist | Delete, or rewrite as a short note |
| `jobs/data/store.backup-2026-12-02.json` | A 234 KB backup of your job store | Yours to keep or drop |
| `packages/diagram` in Vider | Three files headed "Copied from the portfolio … fix both copies" | Accept the copy, or publish one package both use |
| Root `@biomejs/biome` and `vitest` in `jobs/package.json`, `@types/mailparser` in `apps/api` | knip says unused; tools run from scripts are a common false positive | Check before removing |

## 8. Stale documentation

`README.md`:

| Line | Says | Is |
|---|---|---|
| 55, 647, 898 | 16 migrations, 15 files, 0001 to 0016 | 17 |
| 124, 164 | The only publisher is `IntentPublisher`; publish returns the intent link | `main.rs:123` builds `ComposerPublisher`, which opens X's composer through Comma and falls back to the link |
| 142 to 149 | Six loops | Also the post checker, build in public and projects loops |
| 145 | Reply loop every 90 minutes, 11:00 to 21:00 | `asterick.toml` sets 120 minutes, 00:00 to 23:59; the README quotes the code defaults |
| 151 | Routes are all in `routes.rs` | 21 are in `replies.rs` and `knowledge.rs`; the table omits skills, projects, now-building, never-mention, backlog and the draft verify routes |
| 633 to 639, 912 | UI routes and folders | Omits `/skills`, `/projects`, `/dev/ui`; `components`, `projects`, `skills`, `dev` |
| 894 to 903 | Repository layout | Omits `replies.rs`, `knowledge.rs`, `abilities/`, several `engine` and `store` files, `content/`, `skills/`; lists `db`, `engine`, `ui` packages as if live |
| 970 | Roadmap: nothing writes `posted` | `store/attempts.rs:588` does |
| Job Manager table | `Engine` is a live package | Nothing imports it |

Elsewhere: `jobs/README.md` (still Applyer, port 3100, a Docker section); `docs/design/comma-panel.md:253` (Open Asterick opens port 3100) and `:140` (`@applyer/api`); `ui/package.json` is still named `harness-ui`.

## 9. Not checked

- `cargo clippy` and unused Cargo dependencies.
- Whether anything outside the repository calls the uncalled routes, reads the write-only columns or uses `inspect_design`.
- Whether `cloudflared` is installed and whether phone access was ever used.
- How `board-cache.json` is loaded.
- knip's unused-export lists, one by one.
- Vider's type check and tests.
