# General chat test (2026-12-13)

Scope: the normal chat page (`kind = chat`), not the X Manager or Job Manager. Code read plus live checks against 127.0.0.1:8790. Nothing was changed and no X action was triggered.

## Capabilities today

| Area | Today |
|---|---|
| Tools in chat | `web_search`, `read_web_page`, `read_skill`, `projects_list`, `project_activity` (core, `abilities/mod.rs`), plus the X ability's Chat-audience tools (`x_read_timeline`, `save_draft`) and jobs-ability tools. The `x_manager` tools (`x_news_top`, `x_draft_story`, `x_drafts`, `x_post_stats`, `x_remember_rule`) are Workspace-only, so plain chat does not get them. |
| Read or write files | No. There is no file tool. `read_skill` reads only skills/*/SKILL.md. |
| Run code or shell | No. No exec tool and no sandbox. |
| Code help | Text only: the model writes code in the reply. Nothing is compiled or tested. |
| Skills | 3 (build-in-public, post-craft-2026, reply-on-big-accounts), listed in the prompt and read on demand. |
| System prompt | `system_prompt` in asterick.toml: "research assistant for growing an audience on X". It is not an overall-assistant prompt. |
| Model choice | None per chat. `Purpose::Chat` routes to `glm` only (`[routing] chat = ["glm"]`, which is also the default). |
| Cloud models for chat | Blocked by design. `Purpose::Chat` is private (`is_public()` is false, `may_leave()` is false), and `resolve_with` returns `PrivateOnCloud` for any relay, gemini, groq or openrouter step. Putting one in `chat = [...]` would fail at startup. |
| Thinking level | One global bool, `[model] thinking = false`. No per-chat or per-request control, and no thinking output shown in the UI. |
| UI model or thinking picker | None. `Composer` is a plain `ChatComposer` (send and stop only). |
| Limits | `max_steps = 12` (then `StepLimit` error), `output = 2048` tokens (a longer reply gives `OutputTruncated` and an error, not a continue), `window = 16384`. |
| API | `POST /api/sessions`, `GET /api/sessions`, `DELETE /api/sessions/{id}`, `GET and POST /api/sessions/{id}/messages` (SSE). The POST body is only `{text}`, with no model, thinking or tool-selection fields. |

## Live results

The default model, glm-4.7-flash on :8080, is down (`/api/status` returns `{"model":false,"bridge":true}`).

- Created session 12 and sent "What is a Rust lifetime? One sentence." The stream returned one event:
  `data: {"type":"error","message":"The local model (GLM) is not running. Start it from Settings → System."}`
  The user message was still stored, with no assistant reply. Session 12 was deleted afterwards (DELETE returned 204).
- In the UI, `ChatPage` uses `useModelDown()`. It disables the composer and shows "The model is not connected" and "The model is not connected, so nothing can be written." The user cannot type at all, and the UI gives no way to pick another model.
- Tests a to d (plain question, Rust function plus test, tool question, long streaming answer) were not run on a cloud model. This is not a Relay or Gemini outage: chat cannot use them under the current code. I made no Relay or Gemini calls. I did not change the config, since that would fail at startup and was out of scope. Streaming and truncation behaviour are known only from the code: text deltas are streamed, and a reply over `output` tokens ends in an error.

## Bugs and UX issues

1. With GLM down, chat is unusable. The composer is disabled and there is no fallback or choice of model.
2. The "chat stays local" rule blocks all cloud use, so the config comment about Gemini or Groq does not apply to chat. A `chat = ["relay:..."]` route would fail at startup with `PrivateOnCloud`.
3. A user message sent while the model is down (or via the API) is stored with no reply. Resending later leaves an orphan user turn in the history.
4. A reply cut at 2048 output tokens is an error (`OutputTruncated`), so long answers and code get cut off. There is no continue.
5. The system prompt is X-audience only. The agent presents itself as an X research assistant, not a general assistant.
6. The server returns `kind` per session, but chat tools are filtered by audience, so the chat tool list differs from X Manager and is not shown in the UI.

## Missing for "overall assistant"

- Code execution: a sandboxed shell, run and test tool (cargo, python) with timeouts and output capture.
- File read, write and edit tools scoped to allowed roots (C:\coding projects), with diffs and approval for writes.
- A model selector and thinking level (off, low, high) in the composer, passed in the POST body and mapped to a route. Relay's `thinking` parameter already exists for gemini-web.
- A privacy policy that allows cloud for chat when the user picks it, for example a per-chat "cloud OK" toggle, instead of an all-or-nothing Purpose rule. Without it the picker has nothing to offer.
- Asterick's own tools in plain chat: queues (drafts, replies, autopilot status), `x_manager` read tools, job tracker, and settings. The read-only ones can be exposed. Anything that sends or posts needs explicit approval.
- A higher output budget with continue-on-length, and an updated general system prompt.
- Visible reasoning and tool traces (partly there in `ToolRow`), and cancel per tool.
