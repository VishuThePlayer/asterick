# Motion engine: Tilde

Design only. Nothing here is built. Code facts were read from the working trees of `C:\coding\portfolio` and `C:\coding\asterick` on 2026-12-11.

The ask: take the 2D diagram engine from the portfolio, make it a small separate web project that renders animated GIFs for X posts, and build it so it grows into a video engine and then a video editor. It is not a "plugin"; that word is kept for account connections such as Gmail.

## Contents

1. [Facts this rests on](#1-facts-this-rests-on)
2. [Taxonomy](#2-taxonomy)
3. [The project](#3-the-project)
4. [Engine architecture](#4-engine-architecture)
5. [Export and X limits](#5-export-and-x-limits)
6. [Reuse of the portfolio code](#6-reuse-of-the-portfolio-code)
7. [Templates](#7-templates)
8. [Asterick integration](#8-asterick-integration)
9. [Phases](#9-phases)
10. [Decisions for the user](#10-decisions-for-the-user)

## 1. Facts this rests on

- `portfolio/src/lib/diagram/scene.ts` (87 lines) and `layout.ts` (111 lines) are pure data and arithmetic: boxes, edges, flows, `route`, `roundedPath`, `draw`, `litAt`. They import nothing from the DOM and can be reused unchanged.
- `player.ts` (199 lines) cannot be reused as it is. It is tied to SVG (`querySelector`, `getPointAtLength`, `dataset.state`), and its clock is an accumulated `elapsed` inside one `requestAnimationFrame` loop that is clamped to 100 ms per tick. The same scene does not give the same picture at the same time twice. Its timing constants are worth keeping: travel 700 ms, dwell 2,100 ms, gate dwell 2,800 ms, approval at 0.6, dot fade 0.18.
- `asterick.ts` is a ready scene with three flows: `post` (8 steps), `apply` (8), `learn` (3).
- `src/lib/globe/renderer.ts` is a WebGL dot globe with its own shaders. It is not part of this engine.
- Asterick's media step is `crates/core/src/engine/media.rs` `choose_gif`: one model call of 200 output tokens, picks a name from a fixed GIF list, kept only at fit 8 or more. A draft stores `media_kind` and `media_query`.
- `xlab/publish.rs` sends `gif_query` to Comma's `x_compose`. `comma/lib/x-compose.ts` `fillComposer` fills the text, clicks **Add GIF**, types the query and clicks the first result. It never touches a send control.
- Comma can already put a file on an `<input type=file>`: `pageUpload` in `comma/lib/page-scripts.ts` builds a `File` from base64 with `DataTransfer`, sets `input.files` and fires `input` and `change`. `upload_resume` gets the bytes from the job engine with `apiFetch`.
- Comma's `host_permissions` are `http://127.0.0.1:8787/*` and `https://x.com/*`. It cannot fetch from Asterick on `:8790` today. It holds the `debugger` permission and `x-compose.ts` already sends CDP commands through `cdp.ts`.
- The verify stage keeps a draft only when every claim has an exact quote in the material. A number inside a rendered clip is a claim too.
- The word "engine" is taken three times in Asterick: the drafting engine (`crates/core/src/engine`), the job engine (`jobs/`), and `trend-engine.md`.
- Node 26.13 is installed. `ffmpeg` is not on the PATH.
- `content/build-in-public/backlog.json` episodes carry a free-text `media_hint` ("architecture diagram", "screenshot of the speed chart", "GIF: this is fine", "none").

## 2. Taxonomy

Five kinds. Each has one test that tells it from the others.

| Kind | What it is | Test | Lives in | Examples |
|---|---|---|---|---|
| **Ability** | A workspace: its own screen, agent prompt, tools, loops and data. | Does it have a place in the sidebar and a goal the user works on for weeks? | `crates/server/src/abilities/*.rs`, the `Ability` trait in `harness-core.md` | X Manager, Job Manager |
| **Connector** | A signed-in link to an outside account. It holds credentials and exposes read and act calls. It has no agent and no goal of its own. | Does it need the user's login to someone else's service? | later: `crates/core/src/connectors/` | Gmail, Calendar, GitHub. Comma is the connector to the user's browser. |
| **Tool** | One function the agent can call in a single step. | Is it one call with typed arguments and one result? | `Tool` trait in `asterick-core` | `web_search`, `read_skill`, `render_media` |
| **Skill** | A Markdown playbook the agent reads when the task matches. No code. | Is it knowledge about how to do something? | `skills/`, `jobs/skills/` | "writing an X thread" |
| **Studio** | A separate product in its own repo with its own UI. It works without Asterick. Asterick drives it through a narrow local contract. | Would the user open it on its own, and could it be released alone? | `C:\coding\<name>` | Tilde (motion), later a video editor |

"Plugin" is not used as a name for any kind. What the user called plugins are **Connectors**.

"Studio" is chosen over "engine" because "engine" already means three things in this repo. Tilde is still described as a motion engine; Studio is only the name of its kind in the harness.

**Where this project fits.** Tilde is a Studio. Asterick does not link its code. One Tool, `render_media`, is the whole surface: it hands Tilde a template name and params and gets a file back. Abilities use that tool; the X ability's media step is the first caller.

**How Asterick talks to a Studio.** A spawned command with JSON in and JSON out, the same pattern as the long-lived `nvidia-smi` child:

```
node <tilde>/dist/cli.js render --spec <file.json> --out <file.gif>
stdout: {"ok":true,"file":"...","bytes":412233,"frames":80,"size":[960,540],"ms":2140}
stdout: {"ok":false,"error":"params.to: expected number"}        exit code 1
```

`tilde serve` exposes the same contract over HTTP on `127.0.0.1:8791` (`POST /render`, `POST /check`, `GET /templates`). The web preview uses it. Asterick uses the command, so nothing extra runs while no clip is being rendered. Config:

```toml
[studios.tilde]
dir = "C:/coding/tilde"     # absent = the studio is off and the media step offers Tenor only
```

## 3. The project

**Name.** Asterick is `*` and Comma is `,`. The sibling is another mark.

| Name | Mark | For | Against |
|---|---|---|---|
| **Tilde** | `~` | A wave: the one punctuation mark that already looks like motion. Five letters, easy to say, a ready logo. | Common word in computing (home directory). |
| Caret | `^` and the text cursor | The caret is the editor's cursor, which suits a timeline playhead. | Reads as a text-editor name; weak for GIFs today. |
| Ditto | `〃` | "The same again" suits frames and loops. | A known clipboard app and a Pokémon. |

**Chosen: Tilde.** `C:\coding\tilde` does not exist. Whether `tilde` is free as an npm name or a domain was not checked; the packages are private workspace packages, so it does not block v0.

**Repo.** `C:\coding\tilde`, pnpm workspace, TypeScript, Vitest, zod (the portfolio already uses zod 4 and Vitest).

```
tilde/
  packages/
    core/        document types, zod schema, presets, easing, evaluate(doc, frame) -> DisplayList. No DOM, no canvas.
    paint/       paint(ctx, displayList) on the Canvas 2D API. Same code in the browser and in Node.
    diagram/     scene.ts and layout.ts from the portfolio, plus the pure flow clock.
    templates/   template(params) -> document, one file each, with a params schema and an example.
    export/      frames -> GIF now, frames -> MP4 later.
  apps/
    cli/         tilde render | check | templates | serve   (Node, @napi-rs/canvas)
    web/         Vite app: pick a template, edit params as JSON, play, scrub, download.
  fonts/         the bundled font files, used by both renderers.
```

**Scope of v0.** A web app with almost no UI (a template picker, a JSON box, a canvas, a scrubber, a Download button) and a headless renderer (CLI and HTTP). No timeline editing, no audio, no video input, no accounts.

## 4. Engine architecture

```mermaid
flowchart LR
  P["Template params<br/>(what GLM writes)"] --> T["template()"]
  T --> D["Document<br/>tracks, clips, layers"]
  D --> X["expand()<br/>presets to keyframes"]
  X --> E["evaluate(doc, frame)<br/>pure"]
  E --> L["DisplayList<br/>draw operations"]
  L --> B["paint() on browser canvas<br/>preview, later the editor"]
  L --> N["paint() on @napi-rs/canvas<br/>headless"]
  N --> G["gifenc -> .gif"]
  N -. v3 .-> M["ffmpeg -> .mp4"]
  B -. v3 .-> W["WebCodecs -> .mp4"]
```

### The document

Plain JSON. Tracks and clips exist from the first version, so the editor in v2 edits the same file the templates produce.

```jsonc
{
  "v": 1,
  "size": [960, 540],
  "fps": 20,
  "duration": 4.0,                 // seconds
  "background": "#0b0b0c",
  "seed": 1,                       // the only source of randomness
  "tracks": [                      // array order is draw order: later tracks are on top
    {
      "id": "main",
      "clips": [
        {
          "id": "speed",
          "start": 0.4, "duration": 3.6,   // on the document's clock
          "layer": { "type": "counter", "from": 427, "to": 656, "suffix": " tok/s", "at": [480, 270], "size": 120 },
          "in": "rise", "out": "fade",     // presets
          "keyframes": {                   // clip-local seconds: [time, value, easing?]
            "value": [[0.3, 427], [2.2, 656, "out"]]
          }
        }
      ]
    }
  ]
}
```

| Part | Rule |
|---|---|
| Track | An ordered list of clips that do not overlap. Order of tracks is z-order. Later: `kind: "audio"`, `muted`, `locked`. |
| Clip | `start`, `duration`, one `layer`, optional `in`, `out`, `keyframes`. Reserved for video: `trim` (offset into a source) and `speed`. |
| Layer | One primitive. Every layer has `at`, `scale`, `rotation`, `opacity`, `anchor`. |
| Keyframes | Per property, `[time, value, easing?]`, sorted by time. Before the first and after the last the value holds. Numbers, points and colours interpolate; strings step. |
| Preset | A named set of keyframes: `fade`, `rise`, `pop`, `wipe`, `type`, `draw` for `in`; `fade`, `drop` for `out`. `expand()` turns them into ordinary keyframes before evaluation, so the editor shows and edits real keyframes. |
| Easing | `linear`, `in`, `out`, `inOut` (the portfolio's quadratic), `back`, `spring` (closed form), `steps(n)`. |

### Primitives

| Layer type | Own properties | Notes |
|---|---|---|
| `text` | `text`, `font`, `size`, `weight`, `color`, `align`, `box`, `reveal` 0 to 1 | `reveal` shows a share of the characters: typing is a keyframe on it. With `box`, text shrinks to fit. |
| `rect`, `ellipse` | `size`, `fill`, `stroke`, `radius` | |
| `path` | `points`, `stroke`, `width`, `corner`, `head`, `progress` 0 to 1 | Uses `roundedPath` geometry. `progress` draws the line on. |
| `image` | `src`, `fit` | `src` is a name from the asset folder or a data URL. No network at render time. |
| `counter` | `from`, `to`, `value`, `decimals`, `prefix`, `suffix`, plus the text properties | Tabular digits so the width does not jump. |
| `diagram` | `scene`, `flow`, `time` | Draws a portfolio `Scene` and its travelling dot. See section 6. |
| `group` | `children` | Moves and fades several layers together. |

Later, without changing the document shape: `video` and `audio` layers (a `src` plus `trim`), transitions between neighbouring clips on a track, and effects as a list on a clip.

### Determinism

`evaluate(doc, frame)` is a pure function of the document and an integer frame number. Time is `frame / fps`, never a clock.

- No `Date`, `performance.now`, `Math.random` or `requestAnimationFrame` in `core`, `paint`, `diagram` or `templates`. A lint rule bans them. Randomness comes from a small generator seeded by `doc.seed`.
- The player in the web app is the only thing with a clock. It maps wall time to a frame number and calls the same function.
- Fonts are files in `fonts/`, registered by both renderers. Nothing depends on what is installed.
- `evaluate` returns a `DisplayList`: a flat array of draw operations with resolved numbers. Tests compare display lists, which needs no pixels. The editor will use the same list for hit-testing.
- The headless renderer is the reference. The browser preview uses the same `paint` code but a different text rasteriser, so glyph edges can differ by a pixel. The same spec rendered twice headlessly must give the same bytes.

### Why the model can author it

GLM never writes a document. It fills a template's params: a flat object of at most about ten short fields. Each template ships a zod schema, hard limits on every string and array, and one example. Layout, timing, colours and fonts are the template's job. Text that is too long shrinks to its box instead of overflowing. Errors come back as one line with the field path, so one retry can fix them.

## 5. Export and X limits

### GIF: gifenc

`gifenc` in both the browser and Node.

- Pure JavaScript, no binary to install, a few kilobytes. `ffmpeg` is not installed on this machine and a GIF does not justify adding it.
- The same encoder runs in the web app's Download button and in the CLI, so both give the same file.
- It exposes quantising and palette mapping as separate steps. Tilde's pictures are flat colour, so one palette is built from sampled frames and shared by all frames. That is faster than a palette per frame, removes colour flicker between frames, and makes files smaller.
- Frames that equal the previous frame are merged into one longer delay. A counter that holds for a second costs one frame.

GIF delays are whole hundredths of a second, so only frame rates that divide 100 are exact. Tilde allows 10, 20, 25 and 50 fps for GIF and defaults to 20.

### MP4, later

- Headless: pipe raw RGBA frames into `ffmpeg` (`libx264`, High profile, `yuv420p`, `+faststart`), with `ffmpeg-static` as the dependency so nothing is installed by hand.
- Browser: WebCodecs `VideoEncoder` with an MP4 muxer, for the editor's Export button.
- X turns an uploaded GIF into a video anyway. Once MP4 works it becomes the default for clips, with better colour at a smaller size, and GIF stays for other places.

### Limits

From X's media best-practices page, read on 2026-12-11:

| | X's limit | Tilde's budget |
|---|---|---|
| GIF size | 15 MB with chunked upload; 5 MB for a simple upload | 5 MB hard cap, 2 MB target |
| GIF dimensions | at most 1280 × 1080 | `wide` 960 × 540, `square` 720 × 720 |
| GIF frames | at most 350 | at most 200 (10 s at 20 fps) |
| GIF pixels | width × height × frames at most 300 million | 960 × 540 × 200 = 104 million |
| Video size, length | 512 MB, 0.5 s to 20 min on a standard account | at most 60 s in v3 |
| Video dimensions | 32 × 32 to 1280 × 1024; 1280 × 720, 720 × 1280, 720 × 720 recommended | 1280 × 720, 720 × 720, 720 × 1280 |
| Video format | H.264 High, YUV 4:2:0, at most 60 fps, aspect 1:3 to 3:1, AAC LC audio | 30 fps |

The page describes the API. The web composer's own GIF cap was not checked in this session; the 5 MB cap is chosen to be safe under either. `tilde render` refuses to write a file over the budget: it first drops to 10 fps, then to a 720-wide frame, then fails with the measured size.

## 6. Reuse of the portfolio code

| File | Decision |
|---|---|
| `scene.ts` | Copy unchanged into `packages/diagram`, without `splitAtDiagram` (a Markdown concern that stays in the portfolio). |
| `layout.ts` | Copy unchanged. `draw(scene, layout)` already gives boxes, paths, arrowheads and checkpoints as numbers. |
| `asterick.ts` | Copy as the first named scene. |
| `diagram.test.ts` | Copy the scene and layout tests. |
| `player.ts` | Rewrite as two pure pieces. |
| `globe/` | Not used. |

The rewrite of the player:

- `flowState(scene, flowId, t) -> { step, arrived, progress, approved, pulse }`. The same state machine as `tick`, computed from `t` with the same constants, instead of accumulated.
- `pointAlong(points, corner, s) -> [x, y]`. Measures the rounded polyline itself (straight runs plus quadratic corners), replacing `getPointAtLength`.
- A canvas painter for a `Drawing` and a `flowState`, replacing the build-time SVG and the CSS states.

**How the portfolio keeps working: copy, then converge.**

1. v0 copies. The portfolio is not touched and has no new dependency. Each copied file's header names the portfolio commit it came from.
2. v2 converges. The portfolio's `player.ts` becomes a thin DOM painter over Tilde's `flowState`, and `scene.ts` and `layout.ts` are imported from `packages/diagram`. It keeps its SVG and CSS; only the clock and the arithmetic are shared.
3. Until then, a fix to the scene or layout arithmetic is made in both places. The files are small and stable, so this is cheaper than wiring a cross-repo package into the portfolio's Cloudflare build this week.

## 7. Templates

Every template takes the common fields below plus its own. Limits are part of the schema.

```jsonc
// common, all optional
{ "size": "wide" | "square", "theme": "ink" | "paper", "title": "≤ 60 chars", "footer": "≤ 40 chars" }
```

| Template | Shows | Params | Limits |
|---|---|---|---|
| `counter` | One number running from A to B | `label`, `from`, `to`, `unit`, `decimals`, `caption` | `label` ≤ 40, `unit` ≤ 10, `caption` ≤ 80 |
| `before_after` | Two cards; the second replaces or sits beside the first | `before: {label, value, note}`, `after: {label, value, note}`, `verdict` | `value` ≤ 16, `note` ≤ 60, `verdict` ≤ 60 |
| `flow` | A dot walking a system diagram | `scene` + `flow`, or `steps` + `gate` | `steps`: 2 to 7 labels of ≤ 14 chars |
| `terminal` | Commands typed, output appearing | `lines: [{kind, text}]`, `prompt` | ≤ 8 lines of ≤ 64 chars |
| `caption` | Meme card: big text over a picture or plain colour | `top`, `bottom`, `image` | each ≤ 80; `image` is an asset name |
| `bars` | Bars growing to their values, one highlighted | `unit`, `bars: [{label, value, highlight}]` | 2 to 6 bars, `label` ≤ 14 |

Examples, as the model would write them:

```json
{ "template": "counter",
  "params": { "label": "GLM-4.7-Flash on one laptop GPU", "from": 427, "to": 656, "unit": "tok/s", "caption": "prompt processing, after the cache fix" } }

{ "template": "before_after",
  "params": { "title": "First token", "before": { "label": "before", "value": "9.4 s", "note": "prompt rebuilt every turn" },
              "after": { "label": "after", "value": "1.1 s", "note": "prefix cache holds" }, "verdict": "8x faster" } }

{ "template": "flow", "params": { "scene": "asterick", "flow": "post", "title": "How a post gets written" } }

{ "template": "flow", "params": { "steps": ["Feeds", "Rank", "Write", "Check", "You", "Post"], "gate": 4 } }

{ "template": "terminal",
  "params": { "prompt": "$", "lines": [ { "kind": "cmd", "text": "asterick draft --story 1842" },
                                         { "kind": "out", "text": "3 versions, best 8.5/10, verified" } ] } }

{ "template": "caption", "params": { "top": "the GPU at 98 C", "bottom": "this is fine", "image": "none" } }

{ "template": "bars",
  "params": { "title": "Tokens per second", "unit": "tok/s",
              "bars": [ { "label": "Q4", "value": 427 }, { "label": "Q4 + cache", "value": 656, "highlight": true } ] } }
```

Notes:

- `flow` with `steps` lays the boxes out in one row itself, because the model cannot place boxes. `gate` is the index of the step drawn as the approval bar. `flow` with `scene` uses a named scene from `packages/diagram`.
- Duration is worked out by the template (a counter is 4 s, a flow is travel and dwell per step, a terminal is characters per second), then capped by the frame budget. The model never sets time.
- `caption` uses the user's own asset folder only. It does not replace the Tenor reaction GIF.
- The numbers above are sample values for the schema, not measurements.

## 8. Asterick integration

### The tool

Motion is a **Tool** backed by a Studio, not an Ability: it has no workspace, no agent and no goal.

```rust
// crates/core/src/studio/tilde.rs
pub struct MediaSpec { pub template: String, pub params: serde_json::Value }
pub struct Rendered { pub file: String, pub bytes: u64, pub frames: u32, pub size: (u32, u32) }

pub async fn render(studio: &Tilde, spec: &MediaSpec) -> Result<Rendered, RenderError>;
pub async fn check(studio: &Tilde, spec: &MediaSpec) -> Result<(), RenderError>;   // schema only, no pixels
```

`render_media(template, params)` is the agent-facing tool over `render`, in the Core set, so Chat and X Manager both get it. Its description lists template names only; the params schema for one template is returned by `check` errors and by a `motion` skill the agent reads on demand. That keeps the 16K window free.

Files go to `data/media/<sha256 of the spec, 16 hex>.gif`. The same spec is never rendered twice. A file is deleted when its draft expires or is rejected.

### The media step

`engine/media.rs` goes from one question to two short calls.

1. **Choose.** The existing prompt gains the template list, one line each. Reply: `{"media": "none" | "gif:<name>" | "clip:<template>", "fit": 0-10, "why": ""}`. The fit gate of 8 stays. A reaction GIF is for jokes; a clip is for a post whose point is a number, a comparison or how something works.
2. **Fill**, only for a clip. The prompt holds that one template's schema, its example, the post and the material. Reply: the params. 300 output tokens.
3. **Check in code.** `check` validates the schema. Then every number in the params must appear in the post or the material, and every `value` string must too. A clip that states something the source does not is dropped. One retry with the error line, then the draft goes out with no media.

Rules that follow from the rest of the system:

- A build-in-public episode may carry `"media": {"template": ..., "params": ...}` in `backlog.json`, written with the episode. It is used as it is and skips both calls. The free-text `media_hint` stays for screenshots.
- Rendering does not use the model, so it does not take the GPU gate. One render at a time, 60 s timeout, below-normal process priority.
- If `[studios.tilde]` is absent or `tilde check` fails at start-up, step 1 is today's prompt unchanged.

Storage, one migration at the next free number: `drafts.media_kind` accepts `'clip'`; new columns `media_spec` (the JSON) and `media_file` (the file name). `media_query` stays for GIFs.

### Where rendering runs, and what it costs

| Option | Verdict |
|---|---|
| Headless Chrome | No. A second browser for a canvas drawing: about 300 MB and seconds to start, on a laptop whose watchdog stops the model under 2.5 GB free RAM. |
| Inside the job engine | No. It would tie a separate product to the Job Manager's process. |
| A Tilde server that is always on | No for Asterick. It exists as `tilde serve` for the web preview only. |
| **A Node command per render, with `@napi-rs/canvas`** | **Yes.** Skia with prebuilt Windows binaries, no browser, no GPU, no VRAM. It exits when the file is written. |

Expected cost, to be measured in v0 and not yet measured: a 4 s clip at 960 × 540 and 20 fps is 80 frames, a few seconds on one CPU core, and a few hundred megabytes of memory at the peak. The acceptance check in v0 sets the real numbers.

### Attaching in the composer

`x_compose` gains `media_file`. With it, the Tenor steps are skipped.

- **Rule.** `media_file` is a bare name matching `^[a-f0-9]{16}\.(gif|mp4)$`. The job engine resolves it inside Asterick's `data/media/` and nowhere else. `x_compose` cannot be made to upload any other file. This goes in `x-compose-rules.ts` with tests.
- **Finding the input.** A new `pageCompose` operation `file-input` finds the composer's `input[type=file]` that accepts `image/gif`. The selector X uses was not inspected in this session; the first v1 task is to read it from the live composer.
- **Setting the file, first choice: CDP.** `DOM.setFileInputFiles` with the absolute path, through the debugger session `x-compose.ts` already opens. No bytes cross the WebSocket, and it will work unchanged for a 50 MB MP4. Whether `chrome.debugger` allows this command on x.com is not verified; it is the first spike of v1.
- **Second choice: `DataTransfer`.** The path `upload_resume` uses today. The job engine serves `GET /v1/media/file?name=` (Comma can already reach `:8787`), Comma passes base64 to a `pageUpload`-style script that sets `input.files` and fires `change`. Fine for a 5 MB GIF, poor for video.
- **Confirming.** The existing `attachment` operation waits for a preview in the composer. The outcome field `gif_attached` becomes `media_attached`.
- **Failure.** As today, the text stays and the note says the media was not attached. The UI then shows **Show file** so the user can drag it in.

The user still presses Post. Nothing here touches a send control.

### Preview and approval in the Queue

- `GET /api/media/{file}` serves from `data/media/`.
- `DraftCard` shows the clip looping under the text, at the composer's width, with its size and length ("1.2 MB · 4.0 s").
- Actions on the media: **Remove**, **Use a GIF instead**, **Try again** (re-runs step 2), **Edit** (a form made from the template's schema, re-rendered on save), **Open in Tilde** (the web app with the spec in the URL).
- Approving the draft approves the media shown. Editing params after approval returns the draft to waiting. Publish refuses a clip whose `media_file` does not match its current `media_spec`.

## 9. Phases

### v0, this week: engine core, three templates, render, preview

Templates: `counter`, `flow`, `terminal`. Between them they exercise counters, the diagram reuse and text reveal.

| Build | Acceptance check |
|---|---|
| `core`: schema, `expand`, `evaluate`, easing, keyframes | `evaluate(doc, n)` called twice gives deep-equal display lists; a test fails if `core` imports a clock or `Math.random`. |
| `diagram`: copied files, `flowState`, `pointAlong` | The portfolio's scene and layout tests pass unchanged. `flowState` at 0, 700 and 2,800 ms matches the old player's travel and dwell. |
| `paint` and `export` with gifenc | `tilde render` of the same spec twice gives byte-identical files. |
| `apps/cli`: `render`, `check`, `templates`, `serve` | `tilde render` of `counter` 427 to 656 writes a GIF under 2 MB at 960 × 540 that loops in Chrome. Wall time and peak memory are printed and recorded here. |
| Three templates | Each example in section 7 passes `check`; a `label` of 200 characters fails with the field path; a 64-character terminal line fits its box. |
| `apps/web` | Paste params, see it play, scrub to any frame, download the same bytes the CLI writes. |
| One real post | A GIF made by Tilde is attached by hand to one build-in-public post. |

### v1: Asterick integration and upload

| Build | Acceptance check |
|---|---|
| Spike: file on X's composer input | A Tilde GIF appears as an attachment in the composer through `DOM.setFileInputFiles`, or the fallback is chosen and written down. |
| `studio/tilde.rs`, `render_media`, `[studios.tilde]` | With the section removed from `asterick.toml`, the media step behaves exactly as today (existing tests pass). |
| Two-call media step, fact check | A clip whose params contain a number absent from the material is dropped (unit test). A backlog episode with `media` renders without a model call. |
| Migration, `/api/media`, Queue preview and actions | A draft with a clip shows it looping; **Edit** re-renders; **Remove** posts text only. |
| `x_compose` with `media_file` | Post opens the composer with text and clip, and no send control is touched (existing rule tests plus one for the name pattern). |
| `before_after`, `bars`, `caption` | Section 7 examples pass `check` and render under budget. |

### v2: the timeline editor

| Build | Acceptance check |
|---|---|
| Timeline UI in `apps/web`: tracks, clips, drag, trim, a keyframe lane, a property panel | A template's output opens as a document; moving a clip changes only `start`; the saved file renders headlessly to the same frames the editor showed. |
| Undo, save and load of `.tilde.json` | A document survives save, load and render with equal display lists. |
| Portfolio converges on `packages/diagram` | The portfolio's diagram tests pass with the shared files; its page looks the same. |

### v3: video and editing

| Build | Acceptance check |
|---|---|
| MP4 export: `ffmpeg-static` headless, WebCodecs in the browser | A 10 s 1280 × 720 MP4 uploads through `x_compose` and plays on X. |
| `video` and `audio` layers, `trim`, `speed`, transitions | A screen recording is cut into three clips with a title card and exported. |
| Clips default to MP4 in Asterick | The Queue previews a `<video>`; GIF remains selectable. |

## 10. Decisions for the user

1. **Name.** Tilde is chosen. Say if Caret or another name is preferred before the repo is created.
2. **The kind's name.** "Studio" is chosen for separate products Asterick drives, and "Connector" for what you called plugins. "Engine" was avoided because it already has three meanings here.
3. **v0 templates.** `counter`, `flow`, `terminal`. Swap one for `before_after` if that is the post you want to make first.
4. **Look.** Should clips use the portfolio's fonts and colours (Fraunces, Geist Mono) so posts and the site match?
5. **Handle in the footer.** Should every clip carry your X handle or "Tilde" in a corner by default?
6. **Portfolio.** Copy now and converge in v2 is chosen. The alternative is to move the portfolio onto the shared package this week, which costs time on its build.
7. **MP4 timing.** X converts GIFs to video on upload. If quality matters sooner, MP4 export can move from v3 to v1.
