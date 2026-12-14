# Gemini tab manager: live test results (2026-12-14)

Run through the owner's live Comma in Edge 159.0.4402.55 (installed `msedge.exe` product version; a 158.0.4370.61 folder also exists). Gemini account `/u/1`. Hand-counted prompts: 5 typed (T4 2, T1 3) plus 1 `gemini_web` call (T2a, no answer returned) = 6 of 8.

## Summary

| Test | Result |
|---|---|
| T3 createSplit | UNKNOWN (no Comma tool can evaluate it). Owner: in `edge://extensions`, Comma, service worker console, run `[typeof chrome.tabs.createSplit, typeof chrome.tabs.unsplit, navigator.userAgent]`. |
| T4 Temporary chat | PASS for text. Canvas: NO (not offered). Pictures: NO (refused). Toggle does NOT survive New chat or reload. |
| T1 leave and return | PASS: A, B, C all complete with the END line. Recovery by URL works. |
| T2 throttling | UNKNOWN. `gemini_web` timed out (see below); lanes stayed "busy". Minimize tests not run. |

## T4 details

- Toggle: `button` "Turn on temporary chat" (ref found with `find "Temporary chat"`; sits at the right end of the top bar, in the main area, not the sidebar). After the click its name is "Turn off temporary chat". No aria-pressed is exposed by read_page; the name flips instead.
- URL: unchanged (`https://gemini.google.com/u/1/app`) after turning it on.
- Marker, on: heading "Just stopping by?" and text "Temporary chats don't appear in recent chats and aren't used to train generative AI models. Saved for around 2 months for safety." After sending, the page shows "Temporary Chat" at the top of the conversation and "Conversation with Gemini". Composer placeholder: "Ask Gemini" (aria-label "Enter a prompt for Gemini", `div[textbox]`).
- This Gemini UI has NO "Tools" menu. The `+` button is "Upload & tools": its menu holds `gem-menu-item[menuitem]` "Upload files", "Add from Drive", "More uploads" (upload enabled in Temporary). The model picker is `button` "Open mode picker, currently Neon": Auto, Everyday help (Hydrogen), Deeper analysis (Neon, checked), Code & complex work (Carbon, locked), "Thinking level" submenu. A model can be chosen in Temporary.
- Prompt 1 (Canvas, 15:28:09, done in about 50 s): no Canvas panel opened, URL stayed `/app` (no chat id), no sidebar entry. Gemini put the code in an inline HTML code block (download and copy icons). The composer then showed "Describe your image" with an "Images" chip, Aspect ratio and Format. Canvas in Temporary: NO (no Canvas entry exists in this UI at all, so this is not evidence it is blocked only there).
- New chat: Temporary turns OFF (button back to "Turn on temporary chat"). Turned on again.
- Prompt 2 (picture, 15:29:41): answered within 40 s with "I'm having a hard time fulfilling your request. Can I help you with something else instead?" No picture. Pictures in Temporary: NO (cause not isolated; no non-temporary control run, budget).
- Reload (`navigate` to `/app`): Temporary OFF again ("Turn on temporary chat"). Sidebar unchanged (same 9 entries, nothing from prompts 1 and 2). Text history check: PASS.

## T1 details (Temporary off; prompt "900-word story ... END-<X>7")

Chat URL appears about 5 to 7 s after Enter (4 s after was still `/app`, so wait longer before recording it). "Stop response" button present while writing.

| Variant | Chat id | Leave | Result at return (page text) |
|---|---|---|---|
| A in-page | `7a8ec42e80e769d7` | click "New chat", 60 s | Complete, ends `END-A7`, about 1100 words (page text incl. sidebar: 1169), no Stop button, no error notice. Title "Keeper of the Light" |
| B page load | `c527763fcd93c53b` | `navigate` to `/app`, 60 s | Complete, ends `END-B7`, 901 words. Title "The Last Light". First read right after navigation showed only 18 words (page still loading); 5 s later full |
| C tab gone | `a1bfa05a15fb9dae` | `close_tab`, 62 s, `open_tab` | Complete, ends `END-C7`, 1038 words. Title "The Fog Bell" |

Pass: B and C both complete with END line. Recovery by URL can be turned on. Generation continues server side.

Cleanup NOT done: Comma refused the Delete click ("Refused: the user has not approved pressing "Delete". Ask them to approve it in the Comma panel"). Did not improvise. The owner should delete these three chats: `https://gemini.google.com/u/1/app/7a8ec42e80e769d7`, `.../c527763fcd93c53b`, `.../a1bfa05a15fb9dae` (titles Keeper of the Light, The Last Light, The Fog Bell, top of the Recents list).

## Real selectors and labels (read_page output)

- Prompt box: `div[textbox]` "Enter a prompt for Gemini" (CSS in gemini-status: `div[role="textbox"][aria-label*="prompt" i]`).
- Temporary toggle: `button` "Turn on temporary chat" / "Turn off temporary chat". Marker: heading "Just stopping by?" before sending; "Temporary Chat" label in the conversation after.
- Sidebar: `button` "Close sidebar" shown while open (and when Temporary is on a "Search chats" button). Nav container `mat-nav-list` "Main actions menu". The sidebar was already open at load; an "open" label was not observed. "New chat" is `a` "New chat" (also `a` "Gemini - new chat").
- Chat row: `a` "<title>" followed by `button` "More options for <title>". The chat menu items are `button[menuitem]`: "Share", "Pin", "Rename", "Mark as unread", "Delete".
- Delete confirm dialog: NOT observed (the Delete click was refused by Comma before the dialog). Label unknown.
- Stop: `button` "Stop response". Send button label was not captured (Enter used).
- Upload: `button` "Upload & tools". Model: `button` "Open mode picker, currently <Model>". Other: "Dictate (^Shift+D)", "Get app", "Settings".
- Refs change per page load (olv-, c8p-, cyk- prefixes): always `read_page` before `find`/`click`/`type`.

## T2 details

- `gemini_web` via `/v1/comma/call` with `{"prompt":"... END-T2a.","request_id":"t2-a","deadline_ms":180000}` returned after 190 s: `{"ok":false,"error":{"code":"timeout","message":"Browser tool \"gemini_web\" timed out after 190s."}}` (started 15:38, Edge visible). No text, no queued_ms, no notes. `gemini_status` GET showed `hour` 1 and `paused` false afterwards.
- After that, `gemini_snapshot` returned `busy` ("Gemini web is busy answering") continuously for more than 10 minutes. `gemini_cancel` for `t2-a` returned `known: true` but did not free it. A second call (`t2-a2`) did not return within 20 s and was cancelled.
- Before the call the hourly bridge counter stood at 20 of 20 (cap hit); it reset to 0 later without waiting long.
- Minimized runs (b, c) not run: baseline did not complete. Also, Comma has no window tool, so a separate window could not be opened, and MinimizeAll would have hit the owner's session.
- Possible cause is the hung lane (not confirmed); the owner may want to look at the Gemini pool tab and the bridge for a stuck lane.
- Note: the generic tools `gemini_status` is not callable through `/call` ("That tool is not available here"); use the GET endpoint.
