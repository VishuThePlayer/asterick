# Vider native AI Studio settings

The loopback jobs bridge accepts one JSON request at `POST /v1/aistudio/chat` with the usual `x-asterick: 1` header. Check `GET /health` for `extensionConnected` and `GET /v1/comma/aistudio-status` for `capabilities.native_settings_v1`. The capability describes the loaded bridge and extension. AI Studio validates each schema separately.

Use `client: "vider"`, a unique `vider-` request ID in `request_id`, `model: "gemini-4-neon"`, `mode: "text"`, `schema_mode: "native"`, `system_mode: "native"`, `require_settings: true`, `keep_chat: false`, `search: false` and `stream: false`. Supply separate `system` and `prompt` strings and an object `schema`. Thinking defaults to `high` and accepts explicit `medium` or `low`. Comma checks the actual selection. Use only instructions suitable for the signed-in Google account. Temporary Chat does not guarantee the System instructions picker has no local history.

## Long High requests

Send `deadline_ms: 300000` for a five-minute bridge wait. The bridge passes 290 seconds to Comma, which reserves the final 15 seconds for reading and cleanup. Queueing and setup consume part of the remaining 275 seconds. The native settings preflight runs before the bridge wait, so the caller should allow a little extra time for the HTTP round trip.

For native High requests with a deadline, Comma waits for the first JSON even when Stop or the thinking indicator disappears. The extension worker schedules individual page reads 750 ms apart. They complete without waiting on a page timer or a pause in page updates. If a read takes 12 seconds, Comma can wake and sample the same owned tab once more within the original budget. A second missed read returns `tab_unresponsive`. This retry never resends the prompt.

An exhausted answer budget returns `timeout`. Cancellation, explicit Studio errors and loss of the tab can end a request earlier. Comma keeps its no-growth guard once text has appeared.

The local Comma maintenance tool `aistudio_status` advertises `capabilities.native_high_watch_v2` and `capabilities.native_worker_poll`. For the Asterick maintenance caller only, `last_native_watch_failure` summarizes a recognized failure at the answering stage of the latest completed native request while the original record remains available. It returns a fixed error code, timing and two indicator flags from the last sampled page state. It omits identifiers, page text and provider messages. A null value gives no evidence of the outcome.

## Coordinate arrays

On 2026-12-15, the Neon editor left Save open with an array validation error for Vider's 5,236-character creation schema. The 4,632-character variant without array bounds also failed at Save. The 4,557-character variant with flat numeric arrays for `path`, `profile` and `spine` passed the native dialog, readback and a live structured reply.

For this editor, keep a coordinate sequence in one array of numbers. An array whose `items` schema is another array triggered the problem. Arrays of objects with typed array fields worked. Vider owns flattening and reconstructing coordinates and must validate lengths, group boundaries and all scene constraints locally. Comma preserves the submitted shape. It does not remove bounds, wrap values or retry with an emulated schema.

## Confirming results

Accept `ok: true` only with the matching request ID, model, requested and applied thinking level, `settings_verified: true`, `schema_via: "dialog"`, `system_applied: "field"`, `temporary: true`, `tools_disabled: true`, `search_applied: false` and `finish: "stop"`. Use `result.json` after application validation.

A refusal can arrive with HTTP 200. Check `error.code`, `error.detail` and `error.sent`. A `schema_save_array` or `schema_save_nested_arrays` code at `schema-save` indicates an array-related editor rejection. Inspect the schema for direct arrays of arrays before submitting a corrected request with a new ID. `schema-input` and `schema-commit` identify entry failures. `schema-readback` means the saved schema could not be confirmed. Diagnostics use predefined categories. Do not log schema values, page messages, prompts or answers.
