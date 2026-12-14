# Asterick chat UI capability test, after the polish deploy (before/after)

Date 2026-12-14, main 45bdac4, live app http://127.0.0.1:8790, driven through Comma (client `tester`) in Edge.
Test chat: **/c/106** (the only chat touched; trashed once and restored from the Trash page, nothing purged). Folder: `C:\coding\_scratch\ui-test-proj2` (Vite files, `node_modules`, saved `App.jsx`).
GIFs: `C:\coding\_scratch\ui-gifs-after\` (900 px, 400 ms per frame, `#n` stamped top-left; frames are screenshots, not video).
Baseline: `ui-capability-gif-test.md` (chat /c/101).
Budget: about 14 Neon calls, 2 images (both ended "Gemini made no picture").

Caveats: Neon was flaky during this run (two "Gemini did not start answering" fast-fails, one 60 s stall). Comma tabs were closed from outside every minute or so; I reopened /c/106 each time (a recording shows a reload there, not an app bug). The Stop scenario was not testable: the 29 s answer ended before my click landed. Image "pager" and queue were not retested (image budget).

## Before / after per glitch

| # | Glitch (before) | Now | Evidence |
|---|---|---|---|
| 1 | Turn drawn twice while answering (scenarios 2, follow-up) | **FIXED** | `02` #2 to #26: one user bubble, then "Opening Gemini 0:01", "Typing", "Answering"; no ghost copy. `06`, `07`, `08a` also one bubble. |
| 1b | Retry duplicates the user bubble | **STILL** for a failure after tools or an image | Image: `04b`, "Try again" added a second identical user message (09:16, then 09:17). Text: `05r`, "The prompt could not be typed into Gemini. Try again" re-sent the prompt as a new bubble (page text shows it twice, 09:19 and 09:20). Not duplicated when Neon had not started at all (`07`, one bubble after Try again). |
| 2 | Auto + folder wrote no files (artifact mode) | **FIXED** | `05`: Build: Auto with ui-test-proj2 wrote package.json, index.html, src/main.jsx, src/App.jsx ("Wrote a file 4 times"). |
| 3 | Permission card below the fold, timer counts the wait | **FIXED** | Screenshot 16:01 (tab reloaded mid-wait): card "Run npm install, Allow once / Deny" docked above the composer, header reads "Waiting for you 7s", not "Running". Recording `s11b` not kept as a GIF (tab died); evidence is that screenshot. The run command then showed "7.4s", the real time (was 4m 07s). |
| 3b | Terminal pane squeezes chat | STILL (accepted) | Side pane opens at the right, chat narrows; chips stay one row. |
| 4 | No search card for Neon web search | **STILL** | `07`: answer in 22 s with sources written inline in the text ("GitHub Releases ... npm ..."), no Searched-the-web card or Sources slip. |
| 5 | Neon 5 min stall, static 49 s cooldown | **FIXED** | Stall: "Gemini did not start answering. Nothing was lost; your message is kept. Try again / Try on Sonnet" after about 60 s (twice). Cooldown: "Gemini cools down, trying again in 0:11" counts down; "Gemini is slow 0:44, Stop, or switch to Sonnet" shows. |
| 6a | Undo toast expires in about 5 s | **FIXED** | `09`: toast "Undo Ctrl+Z" still present 9 s after trashing. |
| 6b | Trash count lags by one | **FIXED** | `09`: sidebar "Trash (5)" right after trashing (was 4 before). |
| 6c | Ctrl+Z (new) | **NEW bug** | I pressed Ctrl+Z 9 s after trashing, with the Undo toast on screen. The chat stayed in the Trash (restored by hand from /trash). Focus may have been off the page body; not proven either way. |
| 7a | Transient "2 / 2" pager, empty "made no picture" box | Failure box now compact (title row with Try again / Edit prompt); pager not retested | `04` last frames, 41 s. |
| 7b | Image reveal hard swap | not seen (both images failed) | |
| 8a | Layout jumps: chip row wrap on model switch | **FIXED** | `03`, `03b`: chip row stays one line when switching to Sonnet and when the High hint shows. |
| 8b | Tool cards collapse into one row | STILL | `05`: ends as "Wrote a file 4 times" with the four cards nested; same jump. |
| 8c | Bare "JavaScript" label, then card pops in | **FIXED (label) / STILL (pop-in)** | `06`: no bare label; frames "Answering 0:27" then the whole App.jsx card at #55 to #58 in one frame. Neon delivers the code in one chunk, so streamed code never shows. |
| 8d | Composer recentering jump | STILL (minor) | `02` #1 to #2: centered composer jumps to the bottom in one frame. |
| 9 | Coarse streaming (1 to 2 chunks) | STILL | `02`: empty until all 4 paragraphs appear in one frame; `07` same. Inherent to Neon's relay. |
| 10a | Model picker lists Neon, Hydrogen, gemini-web twice | **FIXED** | The relay duplicates are now one collapsed "Via Relay" group at the bottom. |
| 10b | "Model is not connected" in sidebar footer | **FIXED** | Footer now reads "Local model is off" (accurate). |
| 10c | No "stopped" marker after Stop | not tested | answer finished first. |
| 10d | Stray "Writing..." line | not seen | |
| ask | Ask again duplicates (new) | **FIXED** | `10`: first Ask again made a versions pager "2 / 2" under the answer, no extra user bubble; second Ask again hit a Neon fast-fail card ("Gemini did not start answering", message kept), also no duplicate. |

## New checks

- **Background process**: Neon ran `npm install` (permission card, allowed), then `start_process` (also asked permission, allowed), then `check_url` (HTTP 200 in 0.1 s) in 61 s total. The reply names process p58a178bb. Side pane shows "Running in the background: vite dev server 127.0.0.1:5199/ [Stop]" (screenshot 16:02). Stop marks it ended and kills the npm wrapper (PID 33028).
- **Permission card docks into view**: yes, see row 3.
- **Retry**: see row 1b.
- **Ask again twice**: see row ask.

## New bugs, ranked

1. **Stop leaves the real server running.** After pressing Stop the API says `ended: true`, but `node ... vite.js --port 5199` (PID 16452) kept listening and answered HTTP 200. "Stop it and everything it started" is false on Windows (the child of `npm` is not killed). I killed 16452 by hand; nothing is listening on 5199 now.
2. **Retry on a failed turn still re-sends the prompt as a second user bubble** (image Try again; tool turn whose summary failed). Only the "did not start answering" case keeps one bubble.
3. **The side pane's "Running in the background" section did not appear in an already-open tab** (screenshot 16:01, 20 s after the process was up, check_url done). It appeared after reopening the chat. The 5 s poll starts only while a process is known, so a process started mid-turn is missed until reload.
4. **Neon reliability**: three of about 14 Neon calls fast-failed or stalled ("did not start answering"), and the "Terminal" side pane stays open on unrelated turns (the chat is narrower for the rest of the session, also in search and artifact scenarios).
5. **Ctrl+Z did not undo a trash** (row 6c), unverified cause.
6. No search card for Neon web search (row 4); code and prose still arrive in one chunk (rows 8c, 9).
7. Both Gemini images ended "Gemini made no picture" in 41 s and 45 s (content path, not UI).

## Neon verdict

Works: answer with honest stage labels (Opening Gemini, Typing, Answering), tools with Build: Auto, permission dock, background process with check_url, versions on Ask again, artifact card and Save to folder (wrote App.jsx), 22 s web answer, 29 s long essay, honest Hydrogen fallback note. Timings: text about 20 s, tool files about 10 s, artifact 35 s, search 22 s, dev-server turn 61 s, essay 29 s.
