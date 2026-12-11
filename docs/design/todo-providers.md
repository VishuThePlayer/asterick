# To do: three model providers with a router and a usage tracker

The user decided this on 2026-12-12. Build after batch 2, together with `todo-reply-context.md`.

## Providers
Keys live only in user env vars; never write them to files.

| Provider | Key | Verified models | Role |
|---|---|---|---|
| GLM-4.7-Flash, local llama.cpp :8080 | none | — | Free and unlimited. Writes posts, replies and chat, and does learning. Anything private. |
| Gemini | `GEMINI_API_KEY` | `gemini-3.5-flash-lite` (vision; 1–4 s), `gemini-3.5-flash`, `gemini-3.1-flash-lite`, `gemma-4-26b-a4b-it`, `gemini-embedding-2` (3072 dims) | Preferred cloud. Images and quoted posts in replies, embeddings, long-page research for skills. |
| Groq | `GROQ_API_KEY` | `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` (text only, no vision) | Fast text fallback when GLM is down, loading or hot, or a reply candidate is about to expire. |

The user wants Gemini used most among the cloud options.

**Decided 2026-12-12:** job-application data (résumé, profile and form screenshots) MAY go to cloud providers. The user said: "let it send to anyone, I don't care". Implement it as a named exception in config (`job_data_to_cloud = true`), not by deleting the rule.

## Router
- Each task kind gets a provider chain:
  - Vision: Gemini 3.5 Flash Lite, then 3.5 Flash, then 3.1 Flash Lite.
  - Reply and quote writing: GLM, then Gemini Flash, then Groq gpt-oss-120b.
  - Embeddings: Gemini.
- Skip to the next provider on 429, 5xx, timeout, or local model down.
- Privacy rule enforced in code: only public X content, web pages and images may go to a cloud provider. Chats, notes, profile, résumé and the never-mention list stay on GLM.
- Free tier facts:
  - Limits are per project: RPM, TPM and RPD.
  - RPD resets at midnight Pacific (13:30 IST).
  - Per-model numbers are only at aistudio.google.com/rate-limit, behind sign-in.
  - Free-tier content is used by Google to improve its products, which is why the privacy rule above exists.
- Keep our own per-provider, per-model counters: requests and tokens per minute and per day. Back off before limits; limits are configurable.

## Usage tracker in Settings
- A table per provider and model: requests today, tokens today, errors, the last 429, and time until the daily reset.
- GLM is shown as free/local.
- A per-task-kind breakdown of who served what.
- Stored in SQLite (next migration number).
