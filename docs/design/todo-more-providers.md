# To do: more free providers, Firecrawl, and scanner scoring

Research by Sonnet on 2026-12-12; limits come from community trackers, so check them in each provider's console before relying on them. Build with `todo-cloud-workers.md`.

## Adopt
1. **OpenRouter `:free`** as a router fallback.
   - Models: NVIDIA Nemotron 3 Ultra, Meta Muse Ember 1.1, and Gemma 4 26B/31B (vision).
   - Free limits: 20 RPM and 50 RPD (1,000 RPD after a one-time $10 top-up). OpenAI-compatible.
   - Key in env var `OPENROUTER_API_KEY`.
2. **SambaNova** `gpt-oss-120b` / `gemma-4-31B` as a small backup.
   - Free limits: 20 RPM, 20 RPD, 200K tokens/day. OpenAI-compatible.
   - Key in env var `SAMBANOVA_API_KEY`.
3. **Firecrawl free** as a `read_web_page` fallback for non-X sites, for when Comma or its tab is unavailable, or for headless jobs.
   - Free: 1,000 credits/month (1 per page via `/scrape`), 10 RPM, 2 concurrent.
   - Comma stays first, because it sees logged-in and paywalled pages. Firecrawl cannot read X.
   - Key in env var `FIRECRAWL_API_KEY`.
4. **Viral-scanner scoring** for the trend engine and reply watcher, run on data Comma already reads, with no X API:
   - velocity is views per hour since posting;
   - score is velocity / max(author followers, 500);
   - an outlier is ≥ 5× the author's median views, an extreme outlier ≥ 20× and ≥ 20k views;
   - poll a post less often as it ages;
   - keep a format library;
   - spike alerts on his own posts: ≥ 2× the reference average and ≥ 20 views/min;
   - respect the read budget.

## Verified on 2026-12-12 with the user's keys
Keys are in user env vars `OPENROUTER_API_KEY`, `SAMBANOVA_API_KEY` and `FIRECRAWL_API_KEY`; never store the values.

- **OpenRouter** (free-tier key):
  - `nvidia/nemotron-3-ultra-550b-a55b:free` works, 1.5 s.
  - `meta/muse-ember-1.1:free` and `nvidia/nemotron-3.5-super-vl:free` answered, but put their output in the reasoning field with `max_tokens` 20. They need a larger `max_tokens`, or should read `reasoning`.
  - `google/gemma-4-31b-it:free` was rate-limited (429).
  - The catalog has 14 free models.
- **SambaNova:** the models list shows GLM-5.3, MiniMax-M3.1-Flash, gpt-oss-120b and gemma-4-31B. In practice it is **not free**: gpt-oss-120b and gemma return 402 `PAYMENT_METHOD_REQUIRED`, GLM-5.3 was overloaded (503) and MiniMax timed out. Skip it unless the user adds billing.
- **Firecrawl:** works; `/v2/scrape` of example.com cost 1 credit.

## Skip
- **monid.ai:** a pay-per-call tool aggregator, not a free tier. $1 trial credit. The pages name no operator, and it asks agents to install a remote skill. Revisit only for paid X data.
- **Retired or changed:** GitHub Models (retired 2026-07-30), Mistral's free API, Hugging Face's free credits, Cerebras (now a paid trial).
- **Cloudflare Workers AI:** last resort only.

## Backup Gemini key (2026-12-12)

The user added a second Gemini key from a different project, stored in the user env var `GEMINI_API_KEY_2`, and a third in `GEMINI_API_KEY_3` (never the values). All three keys tested OK on 3.5-flash and 3.5-flash-lite. Plan: an optional `backup_key_envs` list on `CloudConfig`. When a key answers 401, 402, 403 or 429, the same model is retried with the next key before the router moves on. The usage ledger and limits stay per key, so the daily quotas add up. The 402 is what the first project returned when its prepaid credits ran out.

Built on `feat/multi-key` (2026-12-12): instead of `backup_key_envs`, every cloud provider takes `key_envs` (a list; `key_env` still works as a list of one). Keys rotate least recently used first; limits and the ledger are per key (migration 0026 adds `provider_calls.key_env`); OpenRouter is a direct provider; Relay is Claude only.
