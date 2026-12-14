# Gemini web: custom MCP apps and Developer Mode (research, 2026-12-14)

Research only. Facts marked (doc) come from Google pages; (inferred) are my reading; unknowns are stated as unknown.

## 1. What it is
- Two related features in the Gemini web app: **Connected Apps > Custom apps** ("Add a custom app", paste an MCP server URL), and **Gemini Apps Developer Mode** (gemini.google.com/devmode, or Settings > Gemini Apps Developer Mode). Developer Mode is a split pane (simulated chat + Event log, Tool schemas, Environment, Authentication tabs) for debugging an MCP server before submitting a "connected app" for Google review via the Google Connected Console. (doc)
- Enable: Settings > Connected Apps (maybe under Personal Intelligence) > Add a custom app; or open /devmode > "Choose an app" > "+ Create new" to connect an HTTPS MCP endpoint as a custom MCP app. (doc)
- Eligibility (doc, help page 17209137): age 18+, US, personal Google account (work/school Workspace NOT supported yet), Keep Activity/history on, English only, custom apps can only be added in the web app (then usable on mobile). No paid-plan requirement is stated, so free is likely OK (unverified). A third-party guide dates its review 28 Oct 2026. Exact launch date: not found in any official page I could reach.
- Use in chat: type "@" and pick the app. Gemini asks manual confirmation for write actions.

## 2. Where calls come from
Not stated outright. Strong indicators it is Google's servers, not the browser: the server must be a **public HTTPS** endpoint; OAuth docs require allowlisting Google's redirect `https://oauth-redirect.googleusercontent.com/r/*`; Developer Mode's Event Log shows tool call/result as Gemini-side telemetry. (inferred) => localhost is NOT reachable; a public tunnel is required. Test this once before building (a tunnel URL with request logging shows the source IPs).

## 3. Transport and auth
- Transport: "standard MCP spec" over HTTPS, JSON-RPC (tools/list, tools/call; "Sync schema" re-fetches tools/list). Streamable HTTP is the safe choice; SSE not documented. (doc/inferred)
- Auth: **OAuth 2.1**. Server must support Authorization Server Metadata (discovery) and ideally Dynamic Client Registration; otherwise "Additional settings > Show more" takes an OAuth Client ID and secret (pre-registered). Docs do not mention static bearer headers or custom headers. (doc) => the "bearer token through a tunnel" idea may NOT be supported as such; plan on a tiny OAuth shim (single user, auto-approve with a secret/consent page).
- Tool annotations `readOnlyHint` / `destructiveHint` are shown as safety badges and drive confirmation cards. (doc)
- Review: only needed to publish publicly as a Connected App; custom (personal) apps skip review but show the "hasn't been reviewed by Google" warning. Rate/tool/timeout limits: none documented.

## 4. Could Asterick expose tools natively?
Yes in principle: an MCP server (streamable HTTP + OAuth) behind a tunnel; user types "@Asterick" in a chat and Gemini can call tools natively. Caveats:
- Tool use is Gemini-decided and needs "@app" selection per prompt (or per chat); Comma would have to type it. Not a guaranteed per-turn deterministic loop like the text protocol.
- Write actions need a manual confirmation click in the UI (Comma could click it, but that is more automation fragility).
- Round trip: Gemini -> tunnel -> local -> back adds roughly 100-500 ms per call; the dominant cost remains Gemini generation (several seconds per model step). Gain: no paste-back turn per tool call (each text-protocol tool call costs a full 15-30 s web turn), so multi-tool tasks should be several times faster. Unmeasured.
- It could replace the text protocol for Neon only for read-ish tools; Asterick still reads the final answer from the DOM. Keep the text protocol as fallback (account not US/personal, feature removed).

## 5. Automation
No API, URL parameter, or CLI documented for adding a connector or selecting it per chat. Adding is a one-time manual setup (fine). Per-chat selection via "@" typing could be driven by Comma; a connected app may persist across chats. UI automation of the consumer app is brittle.

## 6. Risks
- Public URL to local tools: anyone finding the URL can probe; must require OAuth, unguessable path, allowlist, rotate. Never expose file write/exec to it.
- Google stores/processes payloads: tool arguments and results go to Google and are subject to Gemini activity retention (human review possible while Keep Activity is on). Google says it does not monitor/secure third-party servers and apps may get more data than needed. Do not return secrets, .env, tokens, private repo contents.
- ToS: using your own account's official Connected Apps feature is a sanctioned path; driving the consumer UI with an extension remains a gray area (unchanged by this). Not legal advice; check Gemini Apps terms.
- Prompt injection: tool results (web search, file contents) enter the model context; a poisoned page could steer later tool calls. Read-only plus confirmation cards limit the blast radius. Note a malicious *chat* content can also cause calls to the exposed tools.

## Recommendation
Worth a small spike (about a day), not a rewrite. Build **`asterick-mcp-ro`**: streamable HTTP MCP, bound to 127.0.0.1, exposed by a tunnel (Cloudflare named tunnel with Access, or ngrok with fixed domain), single-user OAuth shim (discovery + DCR or pre-registered client id/secret), per-tool `readOnlyHint: true`, path allowlist, size caps, audit log, kill switch, secret redaction.
Phase 1 tools (read-only): web search, read file within allowlisted roots (no dotfiles/.env/keys), list/grep, project status/memory read, docs lookup.
Phase 2 (only if latency win is proven): narrowly scoped writes to a scratch/outbox dir with confirmation cards.
**Never expose:** shell/command execution, arbitrary file write/delete, git push/commit, anything reading credentials/env/token stores/browser profiles, Comma/browser control, X posting/autopilot, email/send actions, process or system control.
Success gate: measure end-to-end time vs the text protocol and the "@app" reliability via Comma; if not clearly better or if the account is ineligible, keep the text protocol.

## Sources
- https://developers.google.com/connected-apps/mcp/dev-mode
- https://developers.google.com/connected-apps/mcp/dev-mode/usage
- https://developers.google.com/connected-apps/mcp/oauth
- https://support.google.com/gemini/answer/17209137
- https://developers.google.com/connected-apps/gpc/perform-the-steps
- https://connectorscout.com/guides/connect-mcp-server-to-gemini (secondary)
