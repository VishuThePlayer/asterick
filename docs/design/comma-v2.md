# Comma v2: real input, viewable images, owned tabs

2026-12-12. Based on a read of `comma/lib/*` and the `/v1/comma/call` route. Root causes are from the code; nothing was re-run, so items marked *(inferred)* need one confirming repro before the fix is called done.

## What the code does today

- `lib/cdp.ts` already has trusted input (`trustedClick`, `trustedType`, `trustedKey`) and `captureScreenshot`, attaching per tab and detaching after 90 s idle.
- Only `click`, `select_option` and the autocomplete retry use it. `type`, `key` and `scroll` are synthetic page scripts.

So v2 is mostly "route the remaining tools through cdp.ts".

## Failures, causes, fixes

### 1. Scroll does nothing on WhatsApp
**Cause.** `pageScroll` (`page-scripts.ts`) only calls `window.scrollBy`. The `scroll` case in `tools.ts` passes `direction` and `amount` and drops `ref`, `x`, `y`. WhatsApp's document never scrolls; an inner pane does, hence "0/958px".

**Fix.** Add `trustedWheel(tabId, x, y, deltaY)` to `cdp.ts` (`Input.dispatchMouseEvent`, `type: 'mouseWheel'`). In `scroll`: a `ref` goes through `pageLocate`, x/y through `lastShotToCss`, neither means viewport centre. Report the nearest scrollable ancestor's position (new `pageScrollerAt`), and say "did not move" when unchanged.

### 2. `type` sets the text but the page ignores it
**Cause.** `pageSetValue` uses the native setter plus untrusted `input`/`change`/`blur` events, or `execCommand` for contenteditable. The trusted retry (`retryIfRejected`) fires only when a plain input *cleared* the value; WhatsApp kept it and ignored it *(inferred)*. `pageKey` is also synthetic.

**Fix.** `type` becomes trusted by default: `trustedClick` on the ref, select-all when `clear`, then `trustedType`. Keep `pageSetValue` for `form_input`/`fill_form`. `key` goes through `trustedKey`, extended with modifiers, a `text` field for printable characters, and the missing named keys (PageDown, Home, End, Space, Delete, arrows).

### 3. Later document clicks download nothing
**Cause.** The manifest has no `downloads` permission and `click` only watches for page changes and new tabs, so Comma cannot tell whether a download started. Chrome's "download multiple files" prompt is the likely blocker *(inferred)*; it is browser UI, and a background tab never shows it.

**Fix.**
- Add `downloads` and `contentSettings` permissions.
- New `lib/downloads.ts`: `watchDownloads()` wraps a click like `watchForNewTabs` does, and the result says `Downloaded <absolute path> (<bytes>)` or `No download started`.
- When the user allows a site in the side panel, offer a "downloads" tick that sets `chrome.contentSettings.automaticDownloads` to `allow` for that host; `removeSite` clears it.
- New `download` tool (`url`, http(s) only) using `chrome.downloads.download` into `Downloads/comma/<client>/`. WhatsApp files are page blobs, so they stay on the click path.

### 4. Another client's search tab became "current"
**Cause** *(inferred; this is the path the code allows)*.
1. `web_search` and `linkedin_search` open their temp tab with a bare `browser.tabs.create`, never registered.
2. `watchForNewTabs` treats any opener-less tab created in the same window within 3 s of a click or Enter as opened by that click.
3. `adoptOpenedTab` excludes only tabs registered to other owners, so the temp tab passes and `rememberTab` makes it current.
4. The search closes it; `runTab` then reopens the dead entry at its DuckDuckGo URL.
5. Switching back failed because `switch_tab` is not in the route's tool list (400).

Also, a missing or invalid `client` becomes `guest`, so unnamed callers share one tab.

**Fix.**
- `agent-tabs.ts`: one `createTab(url, {temp})` helper for every tab Comma opens, recording ids in an `extensionMade` set. `watchForNewTabs` skips those. Adopt an opener-less tab only when `requestedWindowSince` confirms the page asked for it.
- `current` becomes a short per-owner stack; when the top tab is gone and was `opened by click`, fall back to the previous one instead of reopening.
- `app.ts`: add `switch_tab` and `close_tab`; reject a missing or invalid `client` with 400; accept an optional `tab` key on every call and refuse a key the caller does not own.

### 5. Screenshots the agent cannot see; no zoom
**Cause.** `screenshot()` does return a data URL and `bridge.ts` passes it through, but only as a base64 string inside JSON. A CLI agent cannot view that. There is no region capture.

**Fix.**
- `app.ts`: when a result has `image`, write it to `DATA_DIR/comma-shots/<client>/<time>.jpg`, return `image_path` (absolute) and drop the base64 unless `args.inline === true`.
- `screenshot` takes `region: [x0, y0, x1, y1]` in the last screenshot's pixels. `captureScreenshot` gains a `clip` option (`Page.captureScreenshot` with `clip` and `scale`) and skips the 1100 px downscale for clips.

### 6. No way to watch a video
New `video_frames` tool: `{ ref?, count?, from?, to?, at?: number[] }`, at most 12 frames.
- `pageVideo` (`page-scripts-extra.ts`) finds the largest visible `<video>`, mutes it, sets `currentTime`, waits for `seeked`, returns its rect and duration.
- The loop runs in `tools.ts` (page timers are throttled in background tabs), capturing each frame with the clip from fix 5.
- `BridgeResponseSchema` (`jobs/packages/shared/src/agent.ts`) gains `images: string[]`; the route saves them and returns `image_paths` with timestamps. Timeout 90 s.

### 7. `read_article` on X video posts returns only the title
**Cause.** `pageArticle` scores `<p>` elements. X posts have none, so the body is empty.

**Fix.** In the `read_article` case, an `x.com/.../status/<id>` URL goes to a new `pageXPost`, reusing `pageXTimeline`'s accessibility-based parsing: text, author, time, counts, images, video poster and duration, first replies.

### 8. Posts that need real gestures
`click` already uses `trustedClick`, but `catch { pageClick }` silently falls back to a synthetic click. Report which one ran ("real" or "synthetic fallback").

## Safety model: unchanged, with two holes closed first

Kept as is: the allow-list (`canActOn`), `pageSensitiveField`, user approval for submit and destructive labels, `x_compose` grants (`grantFor`), caller names and queues, pause.

Real input makes two existing gaps matter, so they ship in the same change as fix 2:
- **Message boxes.** Nothing in the generic path stops typing into a chat composer today. Add `pageMessageBox(ref)` (a contenteditable or textarea labelled message, reply, comment or post). Outside callers are refused on `type`, `key` and `form_input` there. Search boxes pass. `x_compose` remains the only way to write a post.
- **Enter.** `pageEnterSubmits` only recognises an `<input>` inside a `<form>`. A trusted Enter in a contenteditable composer would send. Treat Enter in a `pageMessageBox` element as a submit: refused, never approvable by the caller.

`scroll`, `screenshot`, `video_frames`, `download` stay in the read tier. `download` is refused on hosts not in the allow-list.

**The debugger banner is acceptable.** Every click and screenshot already shows it. Keep attach-on-demand and the 90 s idle detach for acting tools: detaching after each call would re-flow the page every time. Add `detachNow(tabId)` for the end of `video_frames` and one-off `screenshot` calls when nothing else was attached.

## Build plan

**Session 1: input, tabs, images** (fixes 1, 2, 4, 5, 8 and both safety holes)
1. `cdp.ts`: `trustedWheel`, wider `trustedKey`, `clip`, `detachNow`.
2. `tools.ts`: `scroll`, `type`, `key`, `screenshot` region; `pageMessageBox`, `pageScrollerAt`.
3. `agent-tabs.ts`: `createTab`, current stack. `app.ts`: tool list, strict `client`, `tab`, image files.

Tests: vitest for key parsing, region-to-clip maths, the current-stack fallback, and `pageMessageBox` on linkedom fixtures (WhatsApp composer and search, X reply box). `app.test.ts`: 400 without `client`; `image_path` exists. Manual: WhatsApp list scrolls; search reacts to `type`; a second client's `web_search` during a WhatsApp click leaves `tabs_list` untouched; typing into the composer is refused.

**Session 2: downloads, video, X posts** (fixes 3, 6, 7)
1. `downloads.ts`, permissions, side-panel tick in `ThisSite.tsx`.
2. `video_frames`, `images` in the shared schema.
3. `pageXPost` with a saved-HTML fixture.

Tests: `pageXPost` fixture; frame-time maths. Manual: five WhatsApp documents in a row each report a path; 8 frames from an X video differ.

## Value to Asterick, in order

1. **Viewable screenshots and zoom** (fix 5). Small, and every other task becomes checkable.
2. **Strict tab ownership** (fix 4). Asterick's own searches broke another session.
3. **Trusted type, key, wheel** (fixes 1, 2). Unlocks WhatsApp exports and Grok research (real typing, inner-pane scrolling).
4. **X post reader** (fix 7). Cheap; feeds X reading directly.
5. **`video_frames`** (fix 6). For Vider only; needs fix 5 first.
6. **Downloads** (fix 3). Needed only for exports.
