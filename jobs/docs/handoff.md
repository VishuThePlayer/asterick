# Applyer — Handoff & Status Log

> Living engineering handoff for `C:\Users\vishu\Desktop\applyer`. Keep this file updated as items in **Left to do** are verified, fixed, or completed.

**Last updated:** 2026-12-02

---

## 1. Project Overview

- **Path:** `C:\Users\vishu\Desktop\applyer` (`pnpm` / Turborepo monorepo, TypeScript, Windows 11, not currently a git repo).
- **Apps:**
  - `apps/api`: Hono API on `127.0.0.1:8787`, run with `tsx`.
  - `apps/web`: Next.js 16 on `127.0.0.1:3100` (main app at `/`, landing page at `/landing`).
  - `apps/extension`: WXT MV3 extension, loaded in Edge from `apps/extension/.output/chrome-mv3`.
- **Packages:** `packages/ai` (LLM client, agent loop), `packages/adapters` (job boards, web search), `packages/shared` (shared schemas, page diff, activity labels).
- **LLM routing:** Groq (free tier, ~8K tokens/min per model) plus optional local `llama.cpp` on `:8080` (`D:\AI\llama.cpp`). Settings mode `"both"` uses the local model for the agent and Groq for chat.
- **Design rules:** `apps/web/style.md` (single accent `#ff5a1f`, Geist font, ruled rows, no gradients or shadows).

---

## 2. How to Run & Check

- **Toolchain note:** `pnpm` and `corepack` are not on `PATH`. Use `npx --no-install pnpm …`, `scripts/dev.ps1`, or the local `node_modules/.bin` binaries.
- **API:**
  ```powershell
  cd apps/api
  $env:APPLYER_NO_WARM = "1"; .\node_modules\.bin\tsx src/server.ts
  ```
- **Web:**
  ```powershell
  cd apps/web
  npx next dev -p 3100 -H 127.0.0.1
  ```
- **Extension rebuild + hot reload:**
  ```powershell
  cd apps/extension
  npx wxt build
  npx wxt build -b edge
  curl -X POST -H "x-applyer: 1" -H "content-type: application/json" -d "{}" http://127.0.0.1:8787/v1/extension/reload
  ```
- **API CSRF header:** Every non-`GET` API request requires `x-applyer: 1`.
- **Checks (run inside each package or via `npx --no-install pnpm typecheck` / `test`):**
  - Typecheck: `npx --no-install pnpm typecheck` (`10/10` packages passing).
  - Tests: `npx --no-install pnpm test` — current passing counts (`120` total): `shared` 14, `ai` 33, `adapters` 25, `api` 33, `web` 7, `engine` 4, `db` 2, `worker` 2.
  - Builds: `next build` (`apps/web`) and `wxt build` / `wxt build -b edge` (`apps/extension`) both passing cleanly.
- **UI testing through the extension bridge:**
  - `POST /v1/comma/call` with `{"tool": "...", "args": {...}, "client": "<name>"}` (each client name gets its own tab; its calls run one at a time) (`navigate`, `read_page`, `get_page_text`, `screenshot`, `click`, `type`, `key`).
  - `click` and `type` only work when the tab is on `localhost:3100`.
  - The chat Send button requires `"intent": "submit"`.

---

## 3. Hard Rules (Do Not Violate)

1. **Never test on live job application forms.** A dry run once submitted a real application. Always use the local test form (`http://127.0.0.1:8787/test/form`) and benchmark `scripts/compare-models.mts groq|local`.
2. **No heavy local-model tests without explicit user approval.** A 128K-context test previously crashed the PC. Only use the 16K `"glm"` preset via `POST /v1/local/start {"preset": "glm"}` (with the memory watchdog active).
3. **Do not install large software (such as Docker Desktop) without asking first.**
4. **Keep token usage low:** use lightweight models for lookups, capable models for implementation, avoid expensive tiers unless requested.
5. **Plain, readable code and plain-English UI text.**
6. **Avoid Python heredocs in Git Bash** for regexes or `\n` escapes (they get corrupted); use a proper edit tool or script file.

---

## 4. Done & Tested (Do Not Redo)

- [x] **Durable chat state:** Chat messages save immediately on send and survive tab switches, reloads, and API restarts. Draft text and active chat ID persist. Sending while a turn runs queues the next message.
- [x] **Streaming & live events:** `GroqClient.chat(req, { stream })` emits `text_delta`, `text_reset`, and `tool_call_start`; SSE route has keepalive and anti-buffering headers; web state reducer lives in `apps/web/app/chat-events.ts`.
- [x] **Phone access:** Cloudflare quick tunnel + 8-char pairing code (`apps/api/src/remote.ts`). Because quick tunnels buffer SSE, off-laptop clients poll `GET /v1/runs/:id?from=N` once per second (`scripts/test-phone-polling.mts`).
- [x] **Token efficiency:** Form-only `read_page`, changed-lines-only page diffs (`packages/shared/src/page-diff.ts`), shorter prompts and tool descriptions, and non-streamed fallback after a malformed tool call.
- [x] **Parallel browser runs:** Each run gets its own background tab (`apps/api/src/run-queue.ts`, `apps/extension/lib/agent-tabs.ts`), controlled by `agent.parallelRuns` (default 2, max 4).
- [x] **Legacy v1 cleanup:** Old Express/SQLite prototype removed from the repo root; backup stored at `C:\Users\vishu\Desktop\applyer-v1-backup.zip`.
- [x] **Environment cleanup (2026-12-02):** Removed `theclawbay` from shell profiles, VS Code settings, `.claude` configs, and global npm CLI so Claude Code uses Anthropic login cleanly.

---

## 5. Left to Do

### 5.1 Docker (Files Written, Never Run)
- **Files:** `apps/api/Dockerfile`, `apps/web/Dockerfile`, `docker-compose.yml`, `tools/searxng-docker-settings.yml`, `.dockerignore`, `.github/workflows/ci.yml`.
- **Prerequisite:** Docker Desktop is not installed — ask the user before installing.
- **Verification checklist:**
  - [ ] `docker compose up --build -d` brings `api`, `web`, and `searxng` up healthy.
  - [ ] Laptop browser at `http://localhost:3100` is not prompted for a pairing code.
  - [ ] Extension reconnects to `ws://127.0.0.1:8787/v1/bridge`.
  - [ ] `REMOTE_EXTERNAL=1 docker compose --profile tunnel up -d` exposes a phone URL that requires the pairing code and blocks `/v1/vault`.
  - [ ] Containerized `api` reaches the host local model at `host.docker.internal:8080`.
- **Watch out for:**
  - `pnpm install --frozen-lockfile --filter` inside Docker images.
  - `next build` now passes after the latest UI updates (still verify inside the Docker builder stage once Docker Desktop is available).
  - Windows bind-mount I/O on `data/` (~107–111 MB `board-cache.json` + atomic renames).
  - In Docker mode `classifyRemote` ignores `x-forwarded-for`, relying on ports being published on `127.0.0.1` only.

### 5.2 Real Phone Verification
- [ ] Inspect mobile layout (`<= 760px` bottom tab bar) and pairing overlay on a physical phone.
- [ ] Verify: chat composer clears the bottom tab bar, Jobs/Tracker/Agent runs views behave cleanly, Agent dock opens as a full-screen sheet, live activity strip updates every ~1s, and unsent typed drafts survive session expiration.

### 5.3 Parallel Runs on Real Pages & Per-Run View
- [ ] Test beyond trivial local runs: CDP background-tab screenshots, trusted clicks in a background tab on a real ATS form (without submitting!), and approvals bringing the right tab to focus.
- [x] Updated `GET /v1/agent/view` and `LiveView` (`apps/web/app/Remote.tsx`) to accept `runId` so each run captures and displays its own tab screenshot (`runLiveTab(runId)` in `apps/extension/lib/agent-tabs.ts`, per-run screenshot map in `apps/api/src/services.ts`, and `runId={run.id}` in `apps/web/app/LiveAgents.tsx`).

### 5.4 Job Search Speed & Quality
- [x] Fixed warm discovery stalls via 15-minute failed-board cooldowns in `discoverJobs` (persisted across restarts in `board-cache.json`) and `workdayRetries: 0` on interactive scans (`workdayRetries: 2` kept for background `refreshBoards`). Re-measured warm search twice across 548 boards (50,418 postings): **Run 1: 3,670 ms**, **Run 2: 32 ms** (down from 72.6 s).
- [x] Trimmed `Services.cache.set` descriptions to 2,500 chars and dropped `raw` in RAM as well as on disk; measured API process memory during 548-board cached discovery at **373 MB RSS / 258 MB heap** (down from ~1.5 GB spike). (Still verify peak RAM during a full cold `refreshBoards()` live run.)
- [x] Tightened `hitToPosting` in `packages/adapters/src/web-jobs.ts` (`GENERIC_CATEGORY_TAIL`, `NON_JOB_HOST`, `NON_POSTING_TITLE`, expanded `LIST_PAGE`) with unit tests in `packages/adapters/test/web-jobs.test.ts`.

### 5.5 LinkedIn Through the Extension
- [x] Updated `pageLinkedInJobs` (`apps/extension/lib/page-scripts-extra.ts`) with incremental virtualized list scrolling, `"See more jobs"` pagination, `data-occludable-job-id` / `data-job-id` / `currentJobId=` selectors, hidden span stripping, DOM authwall detection, right-pane & guest detail extraction (`description`, `applicantCount`, `applicationNumber`, `workMode`, `employmentType`, `experienceLevel`, `easyApply`, `applyUrl`), and fractional `hours` support (`0.25h` -> `r900`, `1h` -> `r3600`, `10h` -> `r36000`).
- [x] Added provider selector (`All providers`, `Company boards`, individual ATS / `Web Search` / `LinkedIn` chips) and `10 hours` window in `apps/web/app/Jobs.tsx`, plus shortlist enrichment (`enrichBoardPosting`, `enrichWebPosting`, `POST /v1/jobs/:id/enrich`) across SmartRecruiters, Workday, web search, and LinkedIn, with 15 min / 1 hour / 10 hour tests.
- [ ] Verify live against signed-in vs. guest LinkedIn pages in Edge after reloading the rebuilt extension. (Applying on LinkedIn remains manual-only.)

### 5.6 Token Reduction
- [x] Added per-site / per-state tool filtering (`selectBrowserTools` in `packages/ai/src/browser-agent.ts` and `selectTools` in `packages/ai/src/loop.ts`): Greenhouse gets `greenhouse_autofill`, non-Greenhouse gets `autofill_form`, and `fill_credential` is included only when login/password/OTP signals appear.
- [x] Built generic one-call form-autofill planner (`buildDomFormPlan` + shared `answerPendingQuestions` in `packages/ai/src/ats-plans.ts`, wired as `autofill_form` in `packages/ai/src/browser-agent.ts` with shared `executeFormPlan`) for non-Greenhouse ATS pages (`Lever`, `Ashby`, `Workday`, `SmartRecruiters`, `Keka`, `Recruitee`, and custom forms).
- [x] Shrunk compact `profileBrief` and site-filtered `SkillLibrary.index(host)` in prompts — measured via `scripts/measure-prompt-size.mts`: browser agent dropped from **8,921 chars (~2,478 tokens)** to **6,823 chars (~1,895 tokens)** (`21/23` tools on Lever), and chat total dropped from **9,429 chars (~2,619 tokens)** to **9,185 chars (~2,551 tokens)**.
- [ ] Monitor tool calls in real runs for malformed/extra arguments since `additionalProperties: false` was removed to save tokens.

### 5.7 Known Small Bugs & Cleanup
- [x] Replaced text matching on `QUEUED` chat bubbles with exact `runId` / `localId` tracking (`apps/api/src/chat-transcript.ts`, `Services.chatView`, `apps/web/app/Chat.tsx`).
- [x] Wired `dockOpen` from `LiveAgents` (`apps/web/app/page.tsx`) into `Chat` so the `MEMORY.md` button reflects when the Agent dock hides Chat's context rail.
- [x] Serialized `TrajectoryLog.record` and `rate` (`packages/ai/src/trajectories.ts`) and recorded stopped runs before emitting terminal status so immediate rating after stop never hits `NOT_FOUND`.
- [x] Updated `Services.deleteChat` (`apps/api/src/services.ts`) to clear `waitingMessages` (and cleared optimistic queue state in `Chat.tsx`).
- [x] Surfaced inline poll/retry errors in `Runs.tsx` and `LiveAgents.tsx` instead of swallowing poll errors silently; hid `Good`/`Bad` rating while a run is `queued`.
- [x] Extracted bridge state into `apps/extension/lib/bridge-state.ts` so `sidepanel/main.tsx` no longer pulls `@applyer/shared` (`zod`) via `tools.ts` — shrunk side-panel chunk from `325.38 kB` to **249.04 kB** (`532.15 kB` total rebuilt bundle).
- [ ] Decide whether to wire up or remove unused scaffold packages (`apps/worker`, `packages/db`, `packages/engine` — referenced by Dockerfiles and `turbo.json` today).

### 5.8 Not Started
- [ ] Permanent phone URL (named Cloudflare Tunnel — requires user's Cloudflare account + domain).
- [ ] Landing page polish (no invented pricing/testimonials; if `/` and `/landing` swap, update the extension's "Open workspace" link too).
- [ ] Job-alert email import setup (Settings → Job alerts, needs user's Gmail App Password).
- [ ] LoRA fine-tuning from rated `data/trajectories.jsonl` runs via `scripts/train_lora.py`.

---

## 6. User's Own To-Dos

- [ ] Rotate the Groq API key (was pasted in an earlier chat).
- [ ] Review **Profile → Answers**: notice period note says `"actual 90"`; `publicAnswer()` strips it so forms receive `"30 days"`.
- [ ] Complete manual-account applications: **Q2** (Workday account creation), **agilon health** (Workday), **Alter Office** (SourcingXPress).
- External references:
  - Tracker workbook: `C:\Users\vishu\Desktop\IMP\Job_Applications\Applyer_Tracker.xlsx`
  - Historical tool log: `C:\Users\vishu\Desktop\IMP\Job_Applications\Auto_Apply_Tool_Log.md`

---

## 7. Maintenance Log

- **2026-12-02:** Created `docs/handoff.md` from session handoff; verified all referenced file paths exist on disk.
- **2026-12-02:** Implemented and verified fixes for §§5.3–5.7 (`LiveView` per-run view, warm discovery negative-cache & RAM trimming from 72.6 s -> 3.67 s / 32 ms & 373 MB RSS, tightened `hitToPosting`, LinkedIn virtualized card extraction, generic `autofill_form` / `buildDomFormPlan`, `selectBrowserTools`, compact prompt/skills index reducing browser prompt from ~2,478 to ~1,895 tokens, all small UI/API bug fixes, extension sidepanel shrunk to `249.04 kB`).
- **2026-12-02 (provider picker + enrichment pass):** Added selective/all provider chips (`Jobs.tsx`, `DiscoveryQuerySchema`, `search_jobs`), fixed fractional `hours` (`15m` / `1h` / `10h`) for LinkedIn `f_TPR` & web search, flagged DuckDuckGo HTTP 202 bot challenges cleanly for browser extension fallback, added full-JD/applicationNumber/applicantCount/workMode extraction across ATS feeds + HTML JSON-LD + LinkedIn right-pane/guest detail + `POST /v1/jobs/:id/enrich`, and verified **120** unit/API tests (`14/14` tasks), `10/10` typechecks, `next build`, and Chrome/Edge `wxt build`.
- **2026-12-07 (local GLM test + hand-driven run, practice pages only):** GLM filled `/test/form` 15/15 twice (3 steps), but the watchdog killed it both times for GPU heat (87 °C, then 90 °C with `--n-cpu-moe 30`), so it never reached the Submit approval and easy-apply / lever-like are untested locally. Hand-driven `/test/easy-apply` through the extension: 11/11, submit guard refused a mislabelled click. Fixed in `page-scripts.ts`: `[role=button]` etc. now named by their own text (pre-selected resume card was `""`); `get_page_text` now reads the open dialog. Open: on the Easy Apply review step the checkbox "Question:" line swallows the summary text; `eval-agent.mts` keeps going after the watchdog kills the model and records false failures. llama.cpp updated to b13046 (old build in `D:\AI\llama.cpp\bin-b12167-backup`).
- **2026-12-07 (look-only check on real Ashby, Greenhouse and Lever forms; nothing filled or sent):** Fixed in `ats-plans.ts`: India work-permission/sponsorship answers were applied to US questions (now always asked); required radio questions were ignored; "Legal Name"/"Preferred Name" unrecognised; hidden latitude/longitude asked; Lever "ATTACH RESUME/CV" link never used (also `page-scripts.ts`). Not yet verified by actually filling a live form. Still open: a permission question that names no country on a foreign job is still answered from the India answer; Ashby location box has no label; "Website" gets the LinkedIn URL.
