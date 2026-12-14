# Asterick, Comma and Relay: an overview for another agent

This explains Vitthal's three connected projects: what each one is, how they fit together, and the rules for working on them. Last updated 2026-12-14. For details, read the code and `docs/design/`; this file is the map.

---

## 1. Asterick: the local AI workbench and X growth engine

**What it is:** a private app that runs on Vitthal's Windows laptop. It has 4 parts:
1. **A chat assistant**, like Claude Code or ChatGPT, but with his own model routing and tools. It works on his real projects.
2. **X Manager:** an X (Twitter) growth engine. It drafts posts and replies in his voice, judges them, and runs an autopilot that schedules posts and sends replies, with strict gates.
3. **Job Manager:** a job-hunt engine that finds, scores and tracks jobs and applications.
4. **Remote access:** phone mode and Show mode (the full desktop UI) over a Cloudflare quick tunnel. Everything still runs on the laptop.

**Location:** `C:\coding\asterick`, a private GitHub repo (`main` is pushed after each merge).

**Stack:**

| Part | Tech | Where |
|---|---|---|
| Backend | Rust (axum, SQLite) | `crates/core` (logic), `crates/server` (HTTP) |
| UI | React + TypeScript + Vite, motion | `ui/src`, built into `web/dist`, which the server serves |
| Job engine and Comma bridge | Node/TypeScript (Hono), pnpm monorepo | `jobs/apps/api`, `jobs/packages/{adapters,ai,shared}` |
| Browser extension | Comma (see §2) | `comma/` |
| Config | TOML | `asterick.toml` (model routes, X handle, providers, chat models) |
| Data | SQLite at schema version 46 | `data/asterick.sqlite` (never commit; back up before migrations) |

**Ports, all on 127.0.0.1 only:**
- `8790`: Asterick (the UI and `/api/...`).
- `8787`: the job engine and Comma bridge (`/v1/comma/call`, `/v1/remote/...`).
- `8799`: Relay (§3).
- `8080`: GLM, a local llama.cpp model. **Currently OFF by the owner's order** (it crashed the PC); don't start it.

### Chat assistant: key features
- **Model picker:** Claude Sonnet and Opus (via Relay; never Haiku), Neon and Hydrogen (Gemini web via Relay and Comma), Gemini API models, Groq gpt-oss, OpenRouter Nemotron, and GLM (local).
- **Thinking levels** Off, Low and High. **Neon on High answers without tools by design.**
- **Tools:** read, list, search, write and edit files; terminal commands; web search; project tools. Models without native tool calls use a **text tool protocol** (`crates/core/src/providers/text_tools.rs`).
- **The working-folder chip** (any folder under `C:\coding`), plus **work in a copy** (a git worktree `chat/s<id>`).
- **The permission engine:**
  - edits can be allowed Once, for 1 h, for 2 h, Always (only inside C:\coding), or denied;
  - commands are only ever Allow once or Deny;
  - protected commands (`git push`, `del /s`) are refused outright;
  - Asterick's own data folder is refused.
- **Modes:** Ask, Plan (`propose_plan`), and Auto-accept (edits in the workdir only).
- **Live runs:** a page opened mid-turn attaches (`GET /api/sessions/{id}/live`). There's a Stop button and a "Writing… 1:20" timer.
- **Privacy:** private work stays local. For cloud chat, paths are allowed and secrets are scrubbed to `[removed]`.
- **The artifact card:** code files with Copy, .zip and Save to folder.
- **In progress:** a sandboxed Preview, the Build chip, Gemini Canvas extraction, and image generation with a "developing" animation.

### Model routing (Settings → Routing)
- Every job (chat, post, reply, quote, check, judge, vision, study, learn, shiplog) has an **ordered fallback list** of models.
- Defaults are in `asterick.toml [routing]`; the owner's edits are DB overrides (migration 0045), hot-reloaded with no restart.
- The UI has drag to reorder, presets, suggestions, Test route, history and undo, and a **Local model off** switch.
- **Rules enforced on the server:**
  - the judge never uses glm;
  - the checker is never only the writer's model;
  - no duplicate models in a route;
  - `private_chat` is glm only;
  - private jobs never go to the cloud.
- **Right now:** reply, quote and check use **Relay (Sonnet, then Neon) plus Gemini** only.

### X Manager and autopilot
- Drafts originals and replies in his voice. A **checker** model judges whether a reply is worth sending and fact-checks it; a **judge** model ranks drafts.
- The autopilot has channels for posts and replies, each set to Draft or Auto by the **owner only**.
- It schedules originals via X's own "Schedule post"; replies can be automatic. It has rate caps, niche-only targets, quiet hours and a kill switch.
- **Hard rules:**
  - an agent never posts, replies or presses Schedule on his behalf, and never changes autopilot modes;
  - never reply to @ramxcodes;
  - never change his display name.

---

## 2. Comma: his own Chrome/Edge extension (the agent's browser hands)

**What it is:** a Chromium MV3 extension, built with WXT, that runs in his **Microsoft Edge** (his everyday browser). It lets Asterick, Relay and agents drive his real signed-in browser safely. It's his own replacement for Claude in Chrome: **browser tasks go through Comma, not Claude in Chrome,** unless he asks.

**Location:** `C:\coding\asterick\comma` (version 0.7.0).
- **Build:** `cd comma && npm run build`, which outputs to `comma/.output/chrome-mv3`.
- **Reload:** the owner reloads it in `edge://extensions`. Outside callers can't reload it.

**How to call it:**
```
POST http://127.0.0.1:8787/v1/comma/call
header: x-asterick: 1, content-type: application/json
body (send from a FILE with curl --data-binary @file):
{"tool":"<name>","client":"<caller-name>","args":{...}}
```

**Tools** (see `comma/lib/tools.ts`):
- **Browsing:** `open_tab`, `navigate`, `read_page` (lists `<ref> <role> "<name>"`), `find`, `click`, `click_sequence`, `type`, `key`, `form_input`, `get_page_text`, `tabs_list`, `switch_tab`, `close_tab`, `screenshot`, `scroll`, `download`, `video_frames`.
- **X:** `x_read_timeline`, `read_article` (X Articles), and `x_compose`, which writes a post but leaves sending to the user.
- **Gemini web:** `gemini_web` (prompt, model, thinking, image mode with `aspect_ratio`, `keep_chat`, `pool`) and `gemini_models`. Only the asterick and relay callers may use these. It's a pool of at most 2 tabs, paced.

**Safety gates** (they must never be weakened):
- **Site allow list:** outside callers may click and type only on sites the user allowed in the side panel. Asterick's own UI at `http://127.0.0.1:8790` / `localhost:8790` is always allowed.
- **Message and send guards:** an outside caller can't type into chat, reply or comment boxes, and pressing Send needs the user's approval in the panel. **The exception** is Asterick's own chat on port 8790.
- **Password and card fields** are never filled. Secrets are never filled.
- **CAPTCHA:** pause and tell the user; never solve or evade one.
- **Tabs:** each owner has its own tabs, kept in a "Comma" tab group. Orphan tabs are swept, and Gemini tabs are capped at 2 (only for `gemini_web`). At most 4 tabs Comma opened are open at once, every owner together (Gemini's count too: it always gets 1, never queued behind other tabs, and at most 2 through `tabBudget.tryLease`); a 5th waits in a queue (90 s, "waiting for a free tab"). Tabs close when their work is done: an X timeline read closes its tab, an outside caller's tabs close after about 2 min with no call (a run's after 10 min), plus `close_tab`. Never closed: the user's own tabs, a tab chosen in the side panel, the focused tab, a tab mid-call, an X composer handed to the user.

---

## 3. Relay: a local OpenAI-compatible gateway

**What it is:** a small Rust server at `127.0.0.1:8799` that gives Asterick and agents one OpenAI-style `POST /v1/chat/completions` endpoint in front of:
- **Claude** (Sonnet or Opus; Haiku is refused), through his Claude plan. `thinking` is off, low (4k), medium (10k) or high (32k).
- **Gemini web** (Neon, Hydrogen), through Comma's `gemini_web`.

**Location:** `C:\coding\relay` (branch master, no remote). It runs from `target\release\relay.exe`, started with PowerShell `Start-Process` from `C:\coding\relay`. Config is `relay.toml`. Caps are optional (0 means none).

**It must be running for the Sonnet, Neon and Claude models to work.** If it's down, Asterick says "Relay is not running".

---

## 4. How they connect

```
Edge (Comma extension) ⇄ WebSocket ⇄ job engine :8787 ⇄ Asterick :8790 ⇄ UI (web/dist)
                                          ▲                    │
                             Relay :8799 ─┘ (gemini_web)       ├─ Relay :8799 → Claude / Gemini web
                                                               ├─ Gemini API, Groq, OpenRouter (direct)
                                                               └─ GLM :8080 (local, currently OFF)
Cloudflare quick tunnel (started by the job engine) → Asterick :8790 (phone mode / Show mode)
```

---

## 5. Running it after a restart
1. **Asterick:** `cd C:\coding\asterick && ./target/release/asterick.exe`
2. **The job engine and Comma bridge:** `cd C:\coding\asterick\jobs && npx -y pnpm@11.25.0 --filter @asterick/api dev`. If port 8787 is busy, kill the old node process by PID.
3. **Relay:** `Start-Process C:\coding\relay\target\release\relay.exe -WorkingDirectory C:\coding\relay`
4. **Edge:** open it, and Comma connects to the bridge on its own.
5. **Do NOT start GLM** until the owner says so.
6. **Check:** `GET :8790/api/status`, `GET :8787/health` (`extensionConnected: true`), and `GET :8790/api/chat/models`.

---

## 6. Rules for any agent working on these
- **Never:**
  - post, reply or schedule on X;
  - change autopilot modes;
  - make payments;
  - solve CAPTCHAs;
  - print or commit secrets. Keys live in Windows user env vars, e.g. `GEMINI_API_KEY`; refer to them by name only.
- **The database:**
  - `VACUUM INTO data/backups/...` before any migration or deploy;
  - never delete data files;
  - check integrity after a crash.
- **Rust:**
  - clippy pedantic with `-D warnings`;
  - no `unwrap`/`expect` outside tests;
  - keep each file's line endings (some are CRLF);
  - `cargo -j 2` and a separate `--target-dir` per worktree.
- **RAM is tight:** only one heavy build at a time. The PC crashed twice on 2026-12-14.
- **The live server serves `web/dist`,** so `npm run build` in `ui/` deploys the UI instantly. Agents build to a scratch outDir instead.
- **The deploy routine:**
  1. stop the server;
  2. back up the DB;
  3. copy the old exe to `asterick.prev.exe`;
  4. copy the new exe in;
  5. `npm run build` in ui;
  6. start the server;
  7. verify `/api/autopilot` and the DB version;
  8. `git push origin main`.
- **Work in git worktrees** (`git worktree add ../asterick-<x> -b <branch>`), then merge into main and push.
- **The team:** Fable advises on architecture and UI, Opus implements (high effort for hard work), and Sonnet tests before every deploy.
- **Taste:**
  - distinctive UI, no AI-slop look;
  - any library is OK whatever its license (the repo is private);
  - fix things completely, with every edge case handled; no workaround hand-offs.
- **His voice on X:** playful bravado and irony are fine; invented project facts and empty hype are not.

## 7. Where to read more
- **`docs/design/`:** the design docs.
- **Chat:** `chat-assistant-spec.md`.
- **Routing:** `routing-service-direction.md`.
- **Neon:** `neon-hardening-and-canvas.md`.
- **Comma as MCP:** `comma-mcp-advice.md`.
- **Gemini web MCP:** `gemini-web-mcp-research.md`.
- **Show mode:** `show-mode-auto-renew-blocked.md`.
- **Tests:** `chat-live-test-comma.md`, `routing-test.md`.
