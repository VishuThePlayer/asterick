# Applyer — your job-search agent

Local-first app that finds fresh jobs straight from company career systems, scores fit honestly,
tracks your pipeline, chats like a coding agent (with memory), and fills applications in **your own
Chrome** through an extension — asking before it submits.

## What's inside
| Part | Path | What it does |
|---|---|---|
| API | `apps/api` | Hono server on `127.0.0.1:8787`: discovery, jobs, chat, agent runs (SSE), vault, settings, extension bridge (WebSocket) |
| Web | `apps/web` | Next.js workspace on `localhost:3100`: Chat, Jobs, Tracker, Agent runs, Profile, Settings |
| Extension | `../comma` | **Comma**, the Chrome side panel, now its own folder at the Asterick root. Runs browser tools (read_page, click, form_input, upload_resume, screenshot…) for the agent |
| Adapters | `packages/adapters` | Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Recruitee, amazon.jobs feeds; ATS detection; free web search |
| AI | `packages/ai` | Groq/local model router, tool loop, chat + browser agents, memory, skills, resume parsing, scoring, training-data log |
| Skills | `skills/*.md` | Site playbooks the agents load on demand (Workday, Greenhouse, Ashby, Lever, email-apply, LinkedIn referral) |

## Run it
1. `cp .env.example .env` and set `GROQ_API_KEY` (or enable a local model in Settings later).
2. `pnpm install` (pnpm 11).
3. `pnpm dev` → API on :8787, web on :3100. Build the extension separately: `cd ../comma && pnpm install && pnpm build`.
4. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `../comma/.output/chrome-mv3`. Click the Comma icon to open the side panel and press **Allow on all sites**.
5. Open http://localhost:3100 → Profile → upload your resume → fill the Application answers.

No `pnpm` on your PATH? Use `npx pnpm install` and `powershell -File scripts\dev.ps1`.

## Run it in Docker (optional)
Needs Docker Desktop. The API, the web app and the search engine run in containers; your browser, the extension and the local model stay on Windows.

1. `docker compose up --build -d`, then open http://localhost:3100.
2. Load the extension as in step 4 above. It connects to `127.0.0.1:8787`, the same address as before.
3. Phone access: `REMOTE_EXTERNAL=1 docker compose --profile tunnel up -d`. The link is in `docker compose logs cloudflared`; the pairing code is under Settings → Phone access.
4. Local model: start `llama-server.exe` on Windows yourself (port 8080). The containers find it at `host.docker.internal:8080`. The Start/Stop buttons in Settings are off in Docker.
5. Stop everything with `docker compose down`. Your data stays in `data/`.

Nothing is reachable from your Wi-Fi: every port is published on `127.0.0.1` only.

## How it stays cheap and honest
- **Jobs come from company APIs, not LLM search.** 0 tokens, real postings, real dates. Web search only discovers *companies*; every board is verified against its ATS before use.
- **LLM routing:** Groq (`gpt-oss-120b` chat, `gpt-oss-20b` extraction/scoring, `qwen3.8-27b` vision for the browser agent). Rate-limit headers are respected; on daily-quota exhaustion everything falls back to your local model (Ollama/LM Studio/llama.cpp). Bulk jobs prefer the local model.
- **Text-first browser agent:** compact element lists instead of screenshots (~1.5K tokens each); screenshots only when needed.
- **No invented facts:** answers come from your profile/answers; missing info → the agent asks you.

## Safety
- API binds to loopback; state-changing calls need `x-applyer: 1` (CSRF guard); the bridge only accepts the extension origin.
- Logins: stored AES-256-GCM encrypted in `data/vault.json`; filled by the server→extension path; **never sent to the LLM**, logs, memory or training data.
- CAPTCHAs/bot checks: the agent pauses and asks you to solve them (no solving/evasion). OTPs are typed by you.
- Submit/apply clicks need your approval unless you choose Autonomous mode.
- LinkedIn is manual-assist only (its User Agreement bans automation).

## Grow the company registry (free)
- `pnpm boards:crawl` — collect board URLs from Common Crawl's public index.
- `pnpm boards:import` — merge public datasets + crawl results, keep boards that currently list India jobs.

## Fine-tuning later
Every agent run is appended to `data/trajectories.jsonl`. Settings → *Download training JSONL* exports good runs in OpenAI chat format for Unsloth/Axolotl LoRA training of an open model you can serve locally. (Groq only hosts LoRA adapters for enterprise accounts.)
