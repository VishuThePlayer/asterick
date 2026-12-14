# Neon round 2: live test (2026-12-14, main e2af5b2)

Result: the live run is BLOCKED. Only item 2 could be tested. Nothing was written to disk by Neon, no Gemini call, no image.

## The blocker: gemini_* tools time out, and the running Comma is not the new build

Evidence:
- `gemini_health` and `gemini_snapshot` (client asterick) both time out at 60 s. `tabs_list` and `open_tab` (same registry lock) answer in under 1 s, so the registry lock is not stuck.
- The running extension rejects args that the new build accepts. Sending a chat turn from Asterick failed at once with: `gemini_web does not take "deadline_ms", "request_id". It takes: prompt, model, images, mode, keep_chat, user, pool, thinking, aspect_ratio.` In the source (`comma/lib/message-box.ts`) and in the built `C:\coding\asterick\comma\.output\chrome-mv3\background.js` (built 14:28) the list also has `request_id`, `deadline_ms`, `canvas`.
- Edge started at 14:35, after the 14:28 build, and its only Comma entry loads `C:\Coding\asterick\comma\.output\chrome-mv3` (Secure Preferences). So the code in memory is older than the file on disk. Most likely a stale service-worker script cache (version is still 0.7.0, so Edge did not invalidate it). Fix that needs the owner: `reload_extension`, or the Reload button on edge://extensions, or bump the version in the manifest.
- Second suspect (not proven): after a restart Edge restores tabs unloaded. A discarded Gemini slot tab never answers `executeScript`, so every gemini_* tool waits for the 60 s tool timeout. Nothing in Comma woke or reloaded such a tab. The Gemini tab is in the Comma group and not visible to `tabs_list` (it lists only the caller's own tabs), so I could not check it.

Code change (not merged, branch `fix/neon-live`, worktree `C:\coding\asterick-neonfix`, commit fcb2fa0): `revive()` in `comma/lib/gemini-web.ts`. A reused slot tab that is `discarded` or `unloaded` is reloaded and awaited before the first page script (used by `slotTab` and `gemini_snapshot`). vitest 295/295 pass, `npm run build` ok. This is defensive and unverified live; it does not fix the stale-build problem.

Next step for the owner: reload the extension, open and sign in the Gemini tab at /u/1 once, then re-run this test. If gemini_health still times out after the reload, the `revive` branch is the candidate.

## Items

| # | Item | Result | Evidence |
|---|------|--------|----------|
| 1 | Neon tool turn | NOT RUN (blocked) | Chat 22 (Neon, Low, folder neon-live, Auto-accept) sent; failed at once with the arg error above and a "Try again" action. The folder stayed empty. No false claim, no file. |
| 2 | High hint | PASS | At High the composer shows "Neon on High answers without tools. Switch to Low for tools"; the button "Switch to Low for tools" set Low (radio checked). |
| 3 | No folder | NOT RUN | Needs a model turn. |
| 4 | Claims warning | NOT RUN | Needs a model turn. |
| 5 | Artifact | NOT RUN | |
| 6 | Canvas | NOT RUN | No Canvas DOM facts could be captured. |
| 7 | Image | NOT RUN | 0 images made. |
| 8 | Failure messages | PARTIAL | The failure shows as a plain error with "Try again". No "answered by Gemini API: Neon was ..." footer appeared, so either no API fallback is set for this chat or it does not trigger on an argument error. Not confirmed either way. |
| 9 | Reload mid-turn | NOT RUN | No turn ever started. |

## Bugs
- (high, environment) Running Comma is older than the build on disk after the Edge restart. Every Neon turn fails with the unknown-arg error. Same cause probably behind the gemini_health timeout.
- (medium, UX) A Neon turn that dies on a Comma arg error shows the raw Comma message to the user ("gemini_web does not take ..."). A version mismatch between Asterick and Comma would be better named ("Comma is out of date: reload it").
- (low) The `unknownArgs` check also fired on `gemini_models` with `{}` once (it named "model"), so Asterick or the bridge may add a `model` arg that `gemini_models` does not list. Not reproduced twice; check.
- (low, unverified) A sleeping Gemini slot tab hangs the tools until the 60 s timeout (see `revive` above).

## Cleanup
Comma tab closed; C:\coding\_scratch\neon-live deleted. Test chat 22 ("create hello.txt ...") was left in Asterick (delete it in the sidebar).
