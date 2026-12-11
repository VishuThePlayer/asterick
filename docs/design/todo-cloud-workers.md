# To do: parallel cloud workers (sub-agents) on Gemini and Groq

User idea, 2026-12-12: GLM runs one generation at a time, so use Gemini and Groq for parallel sub-agents, staying within quota, to get more work done. Build after learner v2 and autopilot land.

## Cloud pool
- The task queue gets a `cloud` worker pool beside the single GPU lane.
- It handles N concurrent tasks, with N derived from the router's per-model rpm/tpm headroom. It never exceeds a model's limits and backs off on 429.
- Fallback when a model is short: Gemini, then Groq, then queue for GLM.

## Sub-agents
The main agent (chat or X Manager) can hand off subtasks: `spawn(purpose, prompt, context)`. It collects the results as they finish, as a fan-out/fan-in.

Uses:
- drafting replies for several Fresh posts at once;
- image and quote descriptions;
- candidate scoring and claim checks;
- research for skills (search, read, notes);
- blind A/B judging.

## Rules
- **Privacy relaxed** (user, 2026-12-12: "I don't prioritise this private, it's okay").
  - Add `[providers.privacy] allow_cloud_for_all = true`, which lets chat, learn, post and profile purposes use cloud routes and the cloud pool.
  - It is a named switch, not a deleted rule.
  - Secrets, API keys, passwords, local paths and the never-mention list are STILL always blocked from leaving, because they protect his accounts.
- **GLM drives Comma.** Browser-agent loops are long multi-step tool runs: job applications, browsing, research clicking. They route GLM first, because it is quota-free and unlimited steps. Gemini is called for vision steps (screenshots, page images) and when GLM is stuck (a repeated failure or a loop). Groq is the fallback when GLM is busy or down. Add a `browse` purpose to `[routing]` (glm, then gemini, then groq) and `browse_vision` (gemini).
- Every sub-agent call is a task: visible in "Working on…", cancellable, and counted in Settings > Providers.
- There is a daily cloud budget per purpose, so a burst cannot burn the whole free quota. Keep about 30% headroom for user-triggered work.
