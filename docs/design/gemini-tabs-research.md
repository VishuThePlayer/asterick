# Gemini web: few tabs, split view, queueing (research, 2026-12-14)

Method: quick web research, no browser or Comma touched. Items marked UNVERIFIED need one live test before design relies on them.
Current Comma state (lib/gemini-web.ts): SlotPool, one background tab per slot reused, `autoDiscardable:false` already set, request starts paced 3 s apart, failed path backs off 1/2/4/8 min, per-slot sweep deletes made chats, kept chats list.

## 1. Split view
- Chrome: native Split View shipped in Chrome 145 (Feb 2026). Extension API lands in Chrome 155: `tabs.Tab.splitViewId` (-1 if none), `tabs.create({splitWithTabId, index})`, `tabs.createSplit([idA, idB])`, `tabs.unsplit(splitViewId)`. No manifest permission. Tabs must be adjacent, same windowId/pinned/groupId, not already split. Source: https://developer.chrome.com/blog/split-view-api-extensions
- Edge: has built-in "Split screen" (two pages in one tab, via menu). I found NO Edge extension API for it; Edge's MV3 tabs API follows Chromium, so the Chrome 155 `splitViewId` may appear once Edge rebases (UNVERIFIED; check `edge://version` and `chrome.tabs.createSplit` existence). Edge split screen is a different implementation from Chrome's (two pages inside one tab), so tabs inside it may not be separate `chrome.tabs` entries. UNVERIFIED. https://www.microsoft.com/edge/features/split-screen
- Visibility/throttling in a split: docs do not say. Reasoning: both panes are on screen, so both should count as visible and not be throttled; unproven. Test: open split, put a timer page in the unfocused pane, watch `document.visibilityState` and timer rate.
- Verdict: split is not a dependable way to avoid throttling. Do not build on it; at most an optional enhancement behind a feature check (`typeof chrome.tabs.createSplit === 'function'`).

## 2. Background throttling
- Hidden tabs: timers run at most 1/s (Chrome 11); budget throttling after 10 s hidden (Chrome 57); intensive throttling, one wake per minute, for pages hidden 5+ min and chained timers (Chrome 88). Audible audio exempts (silent audio does not). Sources: https://developer.chrome.com/blog/background_tabs , https://developer.chrome.com/blog/timer-throttling-in-chrome-88
- Freezing: Chrome 133 (Feb 2025) freezes CPU-heavy hidden tabs when Energy Saver is on. https://developer.chrome.com/blog/freezing-on-energy-saver . Edge has Sleeping Tabs (similar; default sleep after a timeout; can exclude sites). Discarding is different (unloads); `autoDiscardable:false` blocks discard only, NOT throttle or freeze.
- Gemini specifically: network streaming (fetch/XHR) is not throttled, so the answer still arrives; rendering (rAF) pauses and DOM updates may be batched, and a third party reports background throttling can stall AI chats (superchargebrowser.com, unverified). Comma's reader should poll with `chrome.scripting` or a message from a content script, not page timers, and not depend on rAF.
- Legitimate keep-alive: (a) `autoDiscardable:false` (done); (b) put the Gemini tab in its own small window, not minimized: occluded or minimized windows count as hidden, but a visible window (even behind others, on Chrome's native occlusion detection) may count hidden on Windows too, so test; (c) Edge settings: add gemini.google.com to "Never put these sites to sleep"; turn off Energy Saver; (d) a Web Lock or in-page tricks do not stop throttling. Silent audio does not help; do not use audible audio.
- Best option: one dedicated window with the 2 tabs, kept non-minimized; tab-per-window is more reliable than background tab in a busy window. UNVERIFIED on Windows 11 occlusion.

## 3. Switching chats in one tab
- Chats are addressable: `https://gemini.google.com/u/<n>/app/<chatId>`; new chat is `/app`. (Comma already uses newChatUrl, pathOf.) Same-tab navigation is SPA-routed; a hard `tabs.update({url})` reloads.
- Navigating away mid-generation: no official statement found. Google's consumer Gemini web does generate server-side and shows the finished turn on reopen in my experience, but this is UNVERIFIED here; the Android app has documented background generation with notification (androidauthority reports). Test: send, navigate to /app, return after 60 s, check answer exists. If it fails, a request must stay in its tab until done.
- Two generations in one tab: no. One chat page has one composer and one in-flight turn; the SPA navigation cancels the page's stream consumer. Even if the server finishes, the client view of the first is lost until reload. So concurrency = number of tabs.

## 4. Deleting chats
- UI path: sidebar chat row, "..." menu, Delete, confirm dialog. No public URL or endpoint; the internal batchexecute RPC is undocumented and changes (do not use). Comma already automates the UI sweep. Activity: deleting a chat deletes its content and the related Gemini Apps Activity entry (University of Michigan guide https://its.umich.edu/communication/collaboration/google/update/delete-and-start-temporary-chats-google-gemini). "Keep Activity" renamed from Gemini Apps Activity.
- Temporary chat: exists (announced 2025-08-13). Not in Recent chats or Activity, not used for training, kept up to 72 h by Google for safety. https://blog.google/products/gemini/temporary-chats-privacy-controls/ . Start: UI toggle (icon in the top bar or new chat menu) -- I found no documented URL parameter; UNVERIFIED if `?temporary=true`-style param exists (inspect the button's handler once). Image generation: reported available (Imagen). Canvas in temporary chat: not documented; test. Temporary chats have no stable chat URL, so you cannot return to them: fine for one-shot Neon requests, wrong for kept chats.
- Recommendation: use temporary chat for one-shot requests (nothing to delete, no history), normal chats only when a chat must be kept/revisited, and keep the existing sweep.

## 5. Queueing facts
- Answer times: not published; typical Flash/Fast 2-10 s, Thinking/Pro 20-90 s, Deep Research minutes. Use Comma's measured numbers, not these.
- Limits: May 2026 change to compute-based limits refreshing every 5 h up to a weekly cap; Pro/Extended thinking/Deep Think/media use more; paid tiers multiples (Plus 2x, Pro 4x, Ultra 20x); help page table lists per-day caps (Pro 3.1: 30/100/500 Plus/Pro/Ultra; Thinking 90/300/1500). Free = basic access. https://support.google.com/gemini/answer/16275805 , https://9to5google.com/2026/04/11/google-ai-pro-ultra-features/ . Limits count per account, not per tab, so extra tabs add no quota.
- "Unusual traffic"/CAPTCHA: no published data on parallel vs serial tabs. Risk tracks request rate and automation fingerprint, not tab count; a few tabs from one signed-in profile at human-like pace is low risk. Keep the 3 s start spacing, add jitter, and back off on any challenge page.

## Suggested design
1. Pool of 2 tabs (maybe in one dedicated non-minimized window), each serial; queue the rest (already SlotPool).
2. Per request: tab goes to new chat (temporary mode if the toggle is verified), send, read answer, then navigate to /app (do not leave a finished chat open), delete if not temporary.
3. Do not rely on navigating away mid-generation, or on split view, until the three tests pass: (a) leave-and-return, (b) throttle behaviour in the Edge window, (c) `createSplit` existence in Edge.
