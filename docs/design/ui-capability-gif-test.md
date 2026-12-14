# Asterick chat UI capability test (GIFs)

Date 2026-12-14, main 5230a6d, live app http://127.0.0.1:8790, driven through Comma (client `tester`) in Edge.
Test chat: **/c/101** (the only chat touched; trashed and restored, nothing purged). Test folder: `C:\coding\_scratch\ui-test-proj` (left in place, now holds the Vite files, `node_modules`, `dist`, and a saved `App.jsx`).
GIFs: `C:\coding\_scratch\ui-gifs\` (900 px wide, 400 ms per frame; frame numbers below are the `#n` stamped top-left of each frame).

Capture limits: Comma `screenshot` takes about 0.5 s per frame once warm, but blocks during navigation, so a cold page load is over before the first frame lands (no loading state was captured). Comma has no console tool (checked `comma/` for one), so there are no console errors.

## Per scenario

| # | Scenario | Result | GIF |
|---|---|---|---|
| 1 | Cold load `/` and `/c/101` | PASS (not observable) | `01-cold-load-home.gif`, `01b-cold-load-chat-page.gif` |
| 2 | Neon Low text answer | ISSUE | `02-neon-text-stream.gif` |
| 3 | Switch to Sonnet | ISSUE (minor) | `03-sonnet-switch.gif`, `03b-neon-high-hint-switch.gif` |
| 4 | Image, lightbox, queue | ISSUE | `04-image-lighthouse.gif`, `04b-image-lightbox.gif`, `04c-image-queue.gif` |
| 5 | Coding with tools (Neon) | ISSUE | `05-neon-coding-tools.gif`, `05b-neon-files-tools.gif`, `05c-neon-npm-permission.gif` |
| 6 | Artifact, Preview, Save | ISSUE | `06-neon-artifact-card.gif`, `06b-neon-artifact-retry.gif`, `06b-artifact-preview-save.gif` |
| 7 | Search | ISSUE | `07-neon-search.gif` |
| 8 | Stop and reload mid-answer | PASS with notes | `08a-stop-mid-answer.gif`, `08b-reload-mid-answer.gif` |
| 9 | Trash, Undo | ISSUE (minor) | `09-trash-undo.gif`, `09b-trash-restore.gif` |
| extra | Neon follow-up context | PASS (glitch) | `09-neon-followup-context.gif` |

### 1. Cold load
Both pages were already fully drawn in the first frame (`01` #1, `01b` #1). The only change over the load was the composer gaining focus (`01` #4 to #5). Persistent oddity on every page: the sidebar footer shows red **"Model is not connected"** while Neon, Sonnet and the image path all worked. The chat page opens scrolled to the bottom with the first lines of the answer cut off (expected).

### 2. Neon Low, 4-paragraph answer (`02`, 15 frames)
- #1 to #4: Enter pressed, nothing changes for about 2 s (send latency, no pending state, composer still shows the text and an active send arrow).
- **#5 to #10: the user message is drawn twice** (two identical bubbles) with "Answering" below, and the sidebar entry reads "Chat 101". The duplicate disappears when the answer ends (#12+) and the title becomes the prompt text.
- #5: the page jumps from centered composer ("Good evening") to the bottom composer in one frame.
- #11 and #12: text arrives in two big chunks (about 2 paragraphs, then all 4). Streaming is visible but coarse (2 visible states for a 17 s answer).
- Timing: 17 s total (label "Neon . 17 s", shows 16 s after reload).

### 3. Sonnet (`03`, 33 frames), Neon High hint (`03b`)
- Sonnet answered in 4 s, done by frame #3. No duplicate bubble seen this time.
- Switching the model re-orders the composer chips (Permissions jumps in front of Ask/Plan) and the row wraps to 3 lines, so the composer grows and the chat shifts up (`03` #1 vs #3).
- Neon on High: hint "Neon on High answers without tools. **Switch to Low for tools**" appears (`03b` #1, #2) and the chip row wraps to 3 rows. Clicking the hint switched Thinking to Low and removed the hint (#3 on). PASS, but the wrap causes a layout jump.
- Model picker lists **Neon, Hydrogen and gemini-web twice** (menu entries duplicated). The "Gemini has no model Neon" error never appeared.

### 4. Image (`04` 78 frames, `04b` 6, `04c` 109)
- Image chip then Square 1:1: chip turns green "Image 1:1".
- Developing card shows a noisy gradient with "Gemini is drawing 0:06 / Cancel" and "Writing 0:05" (#6 to #12). **#13: a pager "< 2 / 2 >" appears under the finished picture while "Writing 0:02" is still shown**, then both vanish (#19). Looks like a transient second-image slot.
- Reveal is a hard swap from the gradient to the picture in one frame (#12 to #13), no fade. 12 s total.
- Result is painterly, not "flat illustration" (content, not UI).
- Lightbox (`04b`): opens (#2), shows "1024 x 1024 . comma:gemini-web", Escape closes it with a 1 frame faded remnant (#4); the picture keeps a green focus ring afterwards.
- Queue (`04c`): the red-fox picture finished before the third could be sent, so no real queue was seen. The third request ("paper boat") ended with **"Gemini made no picture. Try again / Edit prompt"** inside a large empty placeholder (11 s). Image budget used: 3.

### 5. Coding with tools (Neon, folder `ui-test-proj`, Auto-accept)
- Folder picker (`05` frame 1): lists about 40 folders of `C:\coding`, a path box accepts the new folder. Works.
- **First prompt ("create a tiny vite ...") with Build: Auto wrote no files.** It ran in "artifact mode" (label "Neon . artifact mode . 18 s"), returned code blocks plus an index.html card, and the folder stayed empty. The Build chip says Auto means "Artifact when there is no working folder", but a folder was set, so Auto picked artifact anyway. Likely cause: the folder was set on an existing chat after creation. No false claim, no "Nothing was changed" warning (correct, no tools ran). `05` #5 shows a "Jump to latest" pill and the text appearing in one burst.
- With Build: Files (`05b`): Neon wrote 4 files in about 8 s with tool cards "Wrote package.json 0.1 s" and "Edited automatically: package.json +14 -0 Undo" (#9 to #11). **At the end all 8 cards collapse into one "Wrote a file 4 times" row (#14), a big vertical jump.** The 4-file summary was truthful (files exist on disk). Total 28 s. No "Nothing was changed" warning. PASS.
- Commands (`05c`): "Run npm install && npm run build" asked permission (Allow once / Deny). Problems:
  - **The permission card is below the fold and the chat does not scroll to it**; the header says "Running ... 9s" and keeps counting while it is only waiting for approval. I clicked a ref that was off-screen and nothing happened; I had to scroll (`scroll down`) to see the card.
  - The terminal pane opens on the right and squeezes the chat (`05c` #10), composer chips re-wrap.
  - Final card reads "Ran run command ... 4m 07s", although the command took 3.4 s (waiting time included).
  - After the command finished the chat sat on "Answering" for about 100 s before Neon's summary arrived. The summary was accurate (exit 0, 14 packages, vite 6.4.6, dist sizes). Only npm install / npm run build were approved, inside the test folder.

### 6. Artifact (Build: Artifact, "single-page animated pricing card in React")
- First attempt ended after about 5 min with "Gemini did not finish answering in time. Try again" (no output).
- **Try again duplicated the user bubble** (two identical bubbles), then showed a cooldown card "Gemini failed a moment ago; this path waits 49 s before another try. Retry" (`06b-neon-artifact-retry.gif`). The "49 s" never counted down. A second Retry made a third bubble. Then it succeeded in 37 s (`06`, "Neon . artifact mode").
- During streaming (`06` #5 to #17) only a **bare "JavaScript" label with an empty area** shows, then the whole card (App.jsx, React, Code/Preview tabs, Save to folder / Copy / Download / Open in side pane) pops in at #21 in one frame.
- Preview (`06b-artifact-preview-save`): the network banner "No network: apps that use Tailwind classes ... until the network is allowed" with "Allow network for this preview" appears (#2). Allowed, the pricing card renders ("Pick your pace", Monthly/Annual) and the banner changes to green "Network on" (#4), each step shifting the layout. Save to folder wrote `App.jsx` to the test folder and added a chat line "Saving the artifact to the working folder / Wrote App.jsx". PASS.

### 7. Search (`07`)
Answered in 20 s with a Vite 8.4 summary ("latest patch v8.4.3 (December 10, 2026)") and "Older tool output was shortened to fit Gemini." But **no web search card appeared** (no "Searched the web" card or sources list); Neon's own browsing was used silently, so the user cannot see how the answer was sourced. Streaming was coarse (#7 empty "Answering", #8 most text).

### 8. Stop, reload
- Stop (`08a`): composer shows "Typing" then "Answering" (#2 to #8); the stop button halted it (#9). Afterwards the user message stays with **no "stopped" marker and no retry affordance**; the composer is ready. PASS with that note.
- Reload mid-answer (`08b`): F5 sent 6 s after Enter; frames show no loading state and the answer continued, so it either reloaded invisibly or the key was ignored (could not tell). The streaming here was fine (4 states, #10 to #13, text visibly grows). A stray "Writing... 0:01" line lingered under the finished text (#13). **Neon answered with Hydrogen High**: the answer carries the note "Gemini answered with Hydrogen High, not Neon; its limit for Neon may be reached." (fallback shown, good).
- Note: midway my two Comma tabs were closed from outside and an `about:blank` tab I did not open appeared (opened about 1 min before). I reopened `/c/101` and continued.

### 9. Trash flow (`09`, `09b`)
- Trashing from the sidebar is instant with no confirm, navigates to `/`, and shows the toast `Chat "Explain how a lighthouse lens works in ..." moved to Trash. Undo` (#3 to #6). The sidebar footer shows a "Trash (0)" row at the moment the chat is trashed (count lags by one).
- **The Undo toast disappeared before I could use it** (about 5 s; my screenshot plus click was about 10 s later), so Undo did not happen. That timing is short for a destructive-looking action.
- Restore from the Trash page worked: chat back at the top of Recents, "The Trash is empty" shown (`09b`). Nothing purged. Chat 101 is back in Recents.

### Extra: multi-turn context (`09-neon-followup-context`)
Neon kept context: asked "Which paragraph of your first answer mentioned mercury?", it answered "The fourth paragraph of my first answer mentioned mercury." (correct, 7 s). **During the answer (#6 to #8) the whole turn is shown twice**: the user bubble and the finished answer line both appear twice (a ghost copy of the turn, answer text above and below the duplicated question) until the final render. Same duplicate bubble as in scenario 2.

## Bugs, ranked

1. **Duplicate turn while answering** (scenarios 2, extra): user bubble, and in the follow-up also the answer, rendered twice until completion; also duplicated user bubbles on Retry (6). Looks like the optimistic copy and the server copy both render.
2. **Neon with a folder set and Build: Auto writes no files** (5): picks artifact mode, empty folder. Only works after setting Build: Files.
3. **Permission prompt is below the fold, no scroll, and the timer counts the approval wait as run time** (5). A user can sit unaware that the AI is waiting on them (it waited over 3 min).
4. **No visible search card for Neon "search the web"** (7).
5. **Neon artifact call timed out after about 5 min, Retry made a duplicate bubble and a cooldown card whose timer is static** (6).
6. **Undo toast expires in about 5 s** (9); Trash count label lags.
7. Image: transient "2 / 2" pager while "Writing" still shows, third request "Gemini made no picture" leaves an empty box (4).
8. Layout jumps: chip row wrapping (3, 3b), tool-card collapse (5b), terminal pane squeeze (5c), bare "JavaScript" label then a pop-in card (6), composer recentering (2).
9. Coarse streaming: Neon text arrives in 1 to 2 chunks in several runs (2, 5, 7), and 4 states in one (8).
10. "Model is not connected" shown while models work; model picker lists Neon, Hydrogen and gemini-web twice; no "stopped" marker after Stop; stray "Writing..." line after finish.

## Neon verdict

Works: answering with Low and High thinking, the High hint and its switch, multi-turn context (correct), file writing with tools (4 files in about 8 s, truthful summary, no spurious "Nothing was changed"), permissioned npm install and build (exit 0, accurate summary), artifact card with Preview and Save to folder, web questions answered with current facts, Stop, Hydrogen fallback with an honest note. The "Gemini has no model Neon" picker error did not appear. Canvas did not open in any run, so no Canvas file extraction was tested; artifact cards came from ordinary code blocks.

Breaks: Auto build mode ignored the folder (no files), one artifact request timed out (5 min), the retry hit a 49 s Gemini cooldown, the 3rd image failed, no search card, and the post-tool summary took about 100 s to start.

Timings (Neon): text answer 17 s; follow-up 7 s; image 12 s (fox 13 s, third failed 11 s); artifact mode code answer 18 s; Files tool turn 28 s; npm turn 495 s wall (about 4 min waiting for approval, command 3.4 s, about 100 s answer start); artifact retry 37 s; search 20 s; foghorn essay 22 s (Hydrogen High). Sonnet comparison: 4 s. Neon calls used: about 15 (limit 18), images 3.
