# Backlog: what is still open (2026-12-12)

The open to-dos in one place. Built and obsolete designs are in `archive/`. Items marked "decided" are the user's current decisions and override older text anywhere in `archive/`.

## Decisions in force

- **Replies:** autopilot may send up to 12 an hour, at least 4 minutes apart (`[autopilot.replies]` in `asterick.toml`). This overrides the lower volumes in `x-manager-advice-fable.md`; its measure-and-stop advice stands.
- **Posts and learning go to the cloud:** `posts_to_cloud` and `learning_to_cloud` are on. A never-mention term still keeps any request at home. Chat stays on GLM.
- **Route order:** free cloud models first, direct from Asterick; Claude (through Relay) after them because it shares the user's plan; GLM always last.
- **Relay is Claude only** (`C:\coding\relay`, port 8799, steps `relay:claude:<haiku|sonnet|opus>`). Gemini, Groq and OpenRouter are called by Asterick directly. Asterick never starts Relay; if it is down the step fails at once and the next is tried.
- **Many keys per provider:** each cloud provider takes `key_envs` (a list). The least recently used key goes first; limits and the usage ledger are per key (`provider_calls.key_env`), so quotas add up. Keys live only in user environment variables, never in files.
- **Job data to cloud:** `job_data_to_cloud = true` (chosen 2026-12-12). It matters only if the job engine ever sends traffic through Asterick, which it does not today.
- **Knowledge base: parked** at the user's request (below).
- **Autopilot starts on** with no track record; guardrails and auto-pause stay (`archive/todo-autopilot.md`).
- **Posts need no click.** The posts gate is pass/fail checks plus the second reader, one post a day, until the reviewer clears its bar (70% on pairs it was not shown the answer to); then the reviewer chooses and two a day go out (`learner-v3.md` section 6).
- **What he taught the writer goes to the cloud** with `learning_to_cloud`: the rules, lessons and example drafts, never the profile. Before this the cloud writers saw none of it.

## Still open, by theme

### Cloud pool and sub-agents
User idea: GLM runs one generation at a time, so run parallel sub-agents on the free cloud providers within quota.
- The task queue gets a `cloud` worker pool beside the single GPU lane. Concurrency N comes from the router's per-model rpm/tpm headroom; back off on 429. Fallback: next cloud step, then queue for GLM.
- Main agent hands off `spawn(purpose, prompt, context)` and collects results as they finish. Uses: replies for several Fresh posts, image and quote descriptions, candidate scoring and claim checks, skill research, blind A/B judging.
- Every sub-agent call is a task (visible in "Working on...", cancellable, counted in Settings > Providers). A daily cloud budget per purpose, with about 30% headroom kept for user-triggered work.
- Privacy: the older idea of one `allow_cloud_for_all` switch is replaced by the per-purpose switches above. Secrets, keys, passwords, local paths and the never-mention list are always blocked from leaving.
- Comma-driving loops (job applications, browsing) run on GLM first (quota-free, unlimited steps); a cloud model is called only for vision steps or when GLM is stuck. A `browse` purpose was proposed (glm, gemini, groq) with `browse_vision` (gemini); not built.

### Providers and tools
- **Firecrawl free** as a `read_web_page` fallback for non-X sites when Comma is unavailable or for headless jobs. 1,000 credits a month, 10 RPM, 2 concurrent; works (`/v2/scrape` cost 1 credit, verified 2026-12-12). Comma stays first (it sees logged-in pages); Firecrawl cannot read X. Key in `FIRECRAWL_API_KEY`.
- **OpenRouter** is built. Two of its free models put their answer in the reasoning field with a small `max_tokens`; the router treats empty content as a failure. `google/gemma-4-31b-it:free` was rate-limited when tested.
- **SambaNova: skip.** The models list shows gpt-oss-120b and gemma-4-31B but they return 402 without billing; GLM-5.3 was overloaded. Revisit only if the user adds billing.
- **Skip:** monid.ai (pay-per-call aggregator, unknown operator, asks agents to install a remote skill), GitHub Models (retired 2026-07-30), Mistral free API, Hugging Face free credits, Cerebras (paid trial). Cloudflare Workers AI is a last resort only.
- Limits in `asterick.toml` come from community trackers; check them in each provider's console.

### Viral-scanner scoring (trend engine and reply watcher)
Run on data Comma already reads, with no X API:
- velocity is views per hour since posting; score is velocity / max(author followers, 500);
- outlier is 5x or more the author's median views, extreme outlier 20x and at least 20k views;
- poll a post less often as it ages; keep a format library; respect the read budget;
- spike alerts on his own posts (2x the reference average and 20 views a minute) become the first-hour follow-up.
Fable dropped the scanner's 1,000-view floor and the X API search for reply targets. See `x-manager-advice-fable.md`.

### The viral playbook and Fable's X Manager advice
Kept as their own files because they hold the reasoning and numbers:
- `todo-viral-playbook.md`: ranking weights, nine changes in order of value, and the tension that AI-written posts sound alike (his median 68 views against Asterick's 4).
- `x-manager-advice-fable.md`: what X's code actually says, ranked changes (reply targets by velocity and earliness, faster reads, originals as "research plus a draft he rewrites", a "what is happening now" card, building mutuals, first-hour follow-up, format library last) and reply tiers. Its learner changes (stop the voice A/B, a pairwise reviewer) are built: `learner-v3.md`.

### Knowledge base (parked)
Idea (2026-12-12), parked for later at the user's request. Not started.
- A knowledge base from his whole PC that Asterick can draw on without leaking anything. Never index or send keys, tokens, passwords, `.env` files, the vault, browser profiles, SSH, banking or ID documents. Use an explicit allow-list of folders, not a deny-list.
- Local only: embeddings and index stay on the machine; cloud models see only snippets that pass the privacy filter.
- Learning how he texts outside X: he will allow it later; leave it.
- Learning from X is allowed now: extend the learner to his X chats (DMs) and more reply history, read through Comma, with the same never-mention and secret filters.

### Cleanup still open from `audit.md`
Work packages 5 to 10 (single provider layer, job engine on Relay, vision for video posters and own-post images, renames and moves, job engine split, UI structure) are described in `audit.md`. Packages 5 and 6 as written assumed Relay fronted every provider; that changed with the multi-key merge, so re-plan them before starting.
