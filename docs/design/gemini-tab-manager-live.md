# Gemini tab manager: live test, 2026-12-14 (main 2ab4e19, Relay 2246122)

Prompts used: 6 (ok, ok, Canvas, ok1+ok2 at once, image) and 1 image. Driven through
`/v1/comma/call`; the image through the same `/api/sessions/:id/images` route the Image chip uses (no browser clicks).
Gemini history was read once through a Comma agent tab (tmxn5yged6nsl, opened and closed by me).

| # | Item | Result |
|---|------|--------|
| 1 | Plain one-shot to Temporary chat | PASS. paths `lane:A tab:reuse new-chat:click temp-toggle:script temp:on ... send:script`; `temporary:true`, `chat_cleanup:"temporary"`, `kept_chat_id:""`, no new "ok" chat in history afterwards. Answer "ok" in about 8 s. |
| 1b | Lane freed (gemini-status) | NOT VERIFIABLE. `/v1/comma/gemini-status` (jobs/apps/api/src/app.ts ~line 363) returns only paused/health/caps/selector_drift; the extension's `lanes`, `lane_b_place` and `cleanup` fields are dropped by the API. Calling `gemini_status` through `/call` gives "That tool is not available here." |
| 2 | Second one-shot reuses lane A, no new tab | FAIL/UNCLEAR. Fired about 1 s after #1: paths `lane:B load:open` (`page_loads:1`), so a second tab was opened although lane A had just answered. Probably lane A still held (cleanup or release) at that instant. Back-to-back when idle was not retested. Tab count not observable (`tabs_list` lists agent tabs, not the Gemini lanes). |
| 3 | Canvas request, chat deleted after answer | PARTIAL. Canvas chat b555f76d24169004 (mine): normal chat, `chat_cleanup:"kept"`, `chat_deleted:false`. That matches the design (Canvas kept 7 days), not the "deleted after answer" expectation. Also `canvas:unread` / `canvas:no-control` (content not read, "Nothing was saved"). `gemini_forget` on my chat returned `deleted:false, later:true, step:"entry"` then, a minute later and again after the image, `step:"probe"` (log `delete:probe-mismatch`, `suspect:true`). The chat is still in history. A deletable normal one-shot was not tested (only images, Canvas and keep_chat need a normal chat, and image chats are kept too). |
| 3b | Delete dialog label/selector | NOT SEEN. Never reached the dialog (probe check stopped it). Health lists `delete-confirm: not-shown`, `menu-item: [role="menuitem"]`. Whether the sidebar had to be opened: not seen. |
| 3c | Failed delete lands on the kept/failed list | NOT VERIFIABLE through the API (cleanup list not exposed, see 1b). It is retried (`later:true`) and not forgotten. |
| 4 | 3 old test chats adopted and deleted | PASS by history. Sidebar no longer shows "The Fog Bell" (a1bfa05a15fb9dae) nor "Creating Text File" (5c3afb11044c2b98); `gemini_forget` on all 3 old ids answers `known:false` (already gone from the registry). Cleanup list itself not visible. |
| 5 | Two at once | PASS. Both answered (`ok1` lane A reuse, `ok2` lane B `paced:2984ms load:open`). Never saw a third lane. Idle close at about 2 min: indirectly (lane B needed `load:open` again about 3 min after its last use), tab not watched directly. |
| 6 | Image via Image chip in a NEW chat | PASS. Asterick session 27 (mine, created and deleted by me: `DELETE /api/sessions/27` gave 204). Stages: sending, drawing (+3 s), fetching (+11 s), saving, done in 14 s. File `data/chat-images/27/img_0541d802b412.webp` (1344x756, 1.37 MB served 200). Gemini chat "Flat Elephant Creation" stays in history 3.5 min later (image chats are `kept` 7 days by design, `chat_cleanup:"kept"`). I did NOT delete it (not created via a path I can safely target; owner may delete). |

## Bugs / evidence
1. `/v1/comma/gemini-status` omits `lanes` and `cleanup` (the extension sends them, gemini-web.ts ~879): the owner and testers cannot see lane holders or the failed list. Fix in app.ts: pass them through `geminiStatus.adopt`/snapshot.
2. `gemini_forget` on my Canvas chat fails at `probe` (`delete:probe-mismatch`). Hypothesis: `first-turn` reads the user turn with Gemini's hidden prefix (e.g. "You said"), or the Canvas path types an altered prompt, so `probeHashOf(first)` (first 24 chars) never equals the hash of the original prompt. Needs a look at `pick('user-turn')` text on a real chat. Result: Canvas chats cannot be deleted by Comma.
3. Second request within ~1 s of the first opened lane B instead of reusing lane A.

## Left behind by me (not deleted)
- Gemini chat b555f76d24169004 "HTML Canvas Hello" (mine; delete fails, see 2). Other "HTML Canvas Hello" is not mine.
- Gemini chat "Flat Elephant Creation" (image, kept by design).
- Files `/c/tmp/gt/*` (scratch).
