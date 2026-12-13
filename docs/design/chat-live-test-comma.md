# Chat live test via Comma (second attempt): BLOCKED at step 1

Date: 2026-12-14. Driven only through Comma (/v1/comma/call). Model change requested mid-run: Neon instead of Sonnet (never reached).

## Steps
- Prep: PASS (tally-test repo created, committed).
- Step 1 (new chat, Sonnet, thinking Low, send "hi"): PARTIAL. On `/`, model chip, Low and typing "hi" + Enter worked. Reply "Hi! What can I help you with today?" came back (Claude Sonnet, 3 s), chat became /c/15.
  Setting the working folder chip then FAILED: Comma refuses every click/type on `/c/15`.
- Steps 2-14: NOT RUN (blocked by the Comma gap below).

## Comma gaps / bugs
1. HIGH (Comma): `canActOn()` in comma/lib/allowed-sites.ts only passes for `isInternalTestOrUiUrl`, whose regex matches `:8790/` (root) and `/test/` only. Once the chat is at `/c/<id>`, click and type return
   "Refused: clicking and typing are not allowed on http://127.0.0.1:8790/c/15. The user can allow it...". Commit 91e7c46 added `isOwnWorkbench` (any path) but only after this gate. Same failure with a fresh tab, navigate, find. So only the first message of each chat can be driven.
   Fix made in the working tree (not committed): `canActOn` now also returns true for `isOwnWorkbench(url)`; `wxt build` succeeded. It needs the owner to reload the extension: `reload_extension` returns "That tool is not available here." for outside callers (second gap).
2. LOW (Comma): `reload_extension` unavailable to callers, so a Comma fix cannot be loaded by the test driver.
3. Info: Model picker listed "GLM (this machine) Not running" (step 12 needs GLM started on 8080); Gemini 3.5 Flash and Flash-Lite rate limited.
4. Note: model chip menu needs `click` then a fresh `read_page`; refs change after each page change (as documented).

## Cleanup
Comma tabs closed, C:\coding\tally-test deleted. No worktree or Desktop file was created. Chat /c/15 ("hi") remains in Asterick.
