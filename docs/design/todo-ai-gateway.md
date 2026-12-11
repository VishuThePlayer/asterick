> Update 2026-12-12: built as its own project, Relay, at `C:\coding\relay` (port 8799), at the user's request. Asterick should call Relay instead of growing its own gateway; what follows is the original plan.

# One AI endpoint for all projects

Decided with the user on 2026-12-12: one local endpoint on Asterick that every project (Asterick, Vider, the job engine, scripts) calls instead of holding its own keys. It is for the user's own projects only: bound to 127.0.0.1, behind the existing `x-asterick` header, never exposed through the phone tunnel, and never shared.

## Shape

- `POST /v1/ai/chat` on the Asterick server. The body is OpenAI chat-completions shaped (`messages`, `max_tokens`, `temperature`, optional `response_format` json) plus `purpose` (a router purpose such as `reply`, `study`, `vision`, `scene`, `check`) or an explicit `model` such as `claude:sonnet`, `gemini:gemini-3.5-flash`, `groq:openai/gpt-oss-120b` or `glm`.
- The answer is OpenAI-shaped too, plus `provider` and `model` fields saying who answered. Existing OpenAI clients work by pointing `base_url` at it.
- The privacy rule, limits, usage ledger and fallback all apply as for Asterick's own calls. A caller name (`x-caller`) shows in Settings > Providers usage.

## New provider: `claude`

- Runs the official Claude Code CLI already logged in on this machine: `claude -p <prompt> --output-format json --model <haiku|sonnet|opus> --system-prompt <ours> --tools "" --strict-mcp-config`, with the prompt on stdin. Measured on 2026-12-12: about 5 s and about 1,300 tokens of overhead with these flags (about 32,000 without them).
- Never reads, copies or forwards the subscription's login token. No proxy that pretends to be the Anthropic API.
- One call at a time, a default cap of 20 calls a day (setting), and it fails over like any provider. The calls share the user's Claude plan limits with their own sessions, so a limit error moves to the next provider and is not retried.
- First routes: `autopilot_check` (last look at a post before Schedule) and the weekly learner review.

## Order

Build after learner v2 and autopilot are deployed, together with the three-key Gemini switch (`todo-more-providers.md`).
