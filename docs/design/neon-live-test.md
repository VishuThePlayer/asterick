# Neon round 2: live test (2026-12-14, main e2af5b2 plus fixes 5069c84 and fcb2fa0)

Second run, after the owner reloaded Comma and fixed the bridge. Setup: Asterick 127.0.0.1:8790, Comma via 8787, Neon at thinking Low unless noted. About 17 Gemini calls, 1 image made plus 1 cancelled.

## Earlier blocker (first run), now explained
- The running Comma was a stale build (the Edge restart did not reload the extension). Reloading fixed it.
- `gemini_health` timed out because the bridge passed `model`, which health refuses. Fixed in 5069c84. `gemini_health` now returns ok with the selector table.

## Results

| # | Item | Result | Evidence |
|---|------|--------|----------|
| 1 | Tool turn | PASS | Chat (Neon, Low, folder neon-live, Auto-accept): "create hello.txt ... then list the folder". Messages API shows 2 real tool results (`created hello.txt: +1 -0`, `.: 1 entries hello.txt (2 bytes)`); the file exists with `hi` (2 bytes). The closing text matches the disk. 31 s. |
| 2 | High hint | PASS (first run) | "Neon on High answers without tools. Switch to Low for tools" and the link switched to Low. |
| 3 | No folder | PASS with a UX bug | Build: Files, no folder, "create notes.txt ...": the note "Nothing was changed on your PC; this model didn't use tools" was saved, nothing written. The "No working folder is set ... Pick a folder" card showed only DURING the turn (seen for about 12 s) and was gone once the answer finished (see bug 2). With Build: Auto and no folder the turn goes to artifact mode instead (a plain `plaintext` code block, no card, nothing written), by design. |
| 4 | Claims warning | PASS | At High, Build: Files, folder set, "create x.txt ...": Gemini said "I've generated x.txt" with no tool call. The persisted reply carries "Nothing was changed on your PC; this model didn't use tools." and `tools:false`. Nothing written. |
| 5 | Artifact | PASS (Download not verifiable) | Build: Artifact, "a single-page animated hello world in React": card "App.jsx / React" with Code and Preview tabs. Preview asks "Allow network for this preview" (esm.sh, cdn.tailwindcss.com); after allowing, the animation rendered. Copy clicked (the "Copied" state is 1.5 s; clipboard not read). Download: Edge has `prompt_for_download: true`, no file landed in Downloads, so it is unverified; the artifact had one file, so no .zip was offered (`Download .zip` only appears for several files). Save to folder: ONE permission card ("Save 1 new file (+473 -0), app.jsx", Save the file / Reject / More); approved, `neon-live\App.jsx` exists (13664 bytes). |
| 6 | Canvas | PARTIAL: fails loudly, extraction fails | At High, "create x.txt" opened Gemini Canvas. The reply shows a Canvas card ("Gemini made this in Canvas, but its code could not be read from the page", Open in Gemini, Forget this chat, Ask for the code) and the `canvas_unread` note: loud, not silent. But the code was not extracted although it was plainly on the page (see DOM notes). "Forget this chat" worked. |
| 7 | Image | PASS | Image chip (needs an existing session, disabled on a new chat; pick a shape from the popover first). "a minimal flat illustration of a rocket", Square: a 1024x1024 webp, `took_ms` 16973, source chip, model relay:gemini-web. File on disk at `data\chat-images\26\img_e66c97694c28.webp` (593344 bytes, equal to the API download), plus `.preview.webp` and `.tiny.png`. Lightbox opens with prompt, size, model. The card shows Download, Save to folder, regenerate and other actions, and the elapsed time. Cancel (second image): the card showed "Sending the prompt 0:18 ... 0:23 Cancel" and, on Cancel, "Cancelled after 0:25. Draw again". I never saw the stage move past "Sending the prompt" in 25 s (Gemini may have been busy with another turn). Download file in the browser not verifiable (Edge save prompt). |
| 8 | Failure messages | PARTIAL | Relay-down not tested (by instruction). No "answered by Gemini API" fallback happened. Seen instead: "Gemini answered with Neon High, not Neon; its limit for Neon may be reached." (see bug 3). |
| 9 | Reload mid-turn | PASS | Reloaded the chat page during a running turn: it re-attached to the run ("Waiting for the model" line and the Stop button) and Stop worked. |

## Bugs
1. (medium) Canvas text not extracted. Real DOM on the kept chat (Gemini, /u/1): the Canvas panel has buttons Expand, Copy prompt, Edit, "Changes saved", Previous version, Next version, Export, Share, Fullscreen, Close, then `div` labelled "Canvas editor". The document text ("hi") sits in a `div` whose accessible name is the content and which carries a tooltip ("Edit directly or with Gemini ... Click anywhere to type and edit directly"). It is a rich-text document (title "x.txt"), not Monaco. Our `canvas-editor` selector is `.monaco-editor`, `[class*="code-editor"]`, `xap-code-editor` and `canvas-doc` is `.ProseMirror`, `[contenteditable="true"]`, `immersive-editor`, `.markdown`; neither matched or the read happened too early. The aria-label route (`[aria-label="Canvas editor"]`) and the "Copy prompt"-less panel buttons are better anchors. I could not read class names or tags with Comma alone: capture with `gemini_snapshot` while a Canvas is open in the slot tab and fix the table (fix/neon-live2 not made; no code bug found, only a selector fact).
2. (medium) The "Pick a folder" action card disappears when the reply finishes, so it is gone exactly when the user wants it (it exists only in the streamed events, not in the saved message). The "Nothing was changed" note stays.
3. (low) "Gemini answered with Neon High, not Neon" appears on turns at thinking Low (artifact turn and the Canvas turn) and Gemini's mode picker showed "Neon High" in the kept Canvas chat. Either the Low level is not being applied in the picker or the downgrade check compares the wrong name. Check.
4. (low) Canvas card title is "x.txtExport": the title read includes the neighbouring Export button text.
5. (low) The save card lists the file as `app.jsx` while the file written is `App.jsx` (case folded in the label only).
6. (low) A new chat disables the Image chip until a first message exists, with no hint why.

## Other notes
- The shared session 26 received a user message ("hey can u improve the project ... three js") that I did not send, at 09:37, while I was testing in it (probably the owner). I did not touch that run, and I did not delete session 26 (it also holds the artifact and rocket image of this test).
- Sleeping-tab fix fcb2fa0 was not exercised separately; `gemini_health` works.

## Cleanup
Comma tabs closed, `C:\coding\_scratch\neon-live` deleted, chats 22 to 25 and the empty 27 deleted via the API, the kept Canvas chat forgotten. Chat 26 left (see above).
