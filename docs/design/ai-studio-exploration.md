# Google AI Studio exploration (replacing Neon)

Date: 2026-12-15. Explorer agent, through Comma (`client: explorer`) in the owner's signed-in Edge (account `/u/1`), plus direct Gemini API calls with `GEMINI_API_KEY` (value never printed).

**Owner direction (2026-12-15):** "Gemini (web) we won't use; we use this Studio thing." AI Studio becomes the core: its structured output, Build mode for big projects, and image generation, carried into Asterick.

Pass 1 was read-only, because Comma refused clicks. Pass 2 ran after the owner allowed the site, with full interaction.

Screenshots are under `C:\Coding\asterick\jobs\data\comma-shots\explorer\` and are referred to by file name below.

## 1. Headline facts

1. **The UI quota is not the API quota.** In the UI, with "No API key selected", these all ran free:
   - Gemini 4 Neon, Gemini Pro Latest, 3.8 Flash, Hydrogen and 3.5 Flash-Lite;
   - image generation (Nano Banana 2 and 3);
   - Google Search grounding;
   - structured output;
   - Build (on Neon).

   On his `GEMINI_API_KEY` free tier, Neon, Carbon, every Pro model and every image model have **limit 0**, and grounding returned 429.
2. **Gemini 4 Carbon is gated in the UI too.** A dialog says "Unlock Gemini 4 Carbon: needs a Google AI Ultra plan or a Gemini API key" (`2026-12-14T19-06-50-311Z-cuta.jpg`). His account has a PRO badge (AI Pro), and that covers everything else.
3. **UI speed is about 2–25 s per answer.** The UI prints its own elapsed time under each answer (`· 7.4s`), which is a free metric to read.
4. **Build makes real, runnable projects.** You can export them as a .zip download, push them to GitHub, or open them in Antigravity. A small app took about 60 s. A 400-word Three.js bodycam spec took 7m 54s on Neon and produced 36 files / 277 KB that build and type-check cleanly; follow-ups took 3m 53s and 19 s.
5. **No CAPTCHA or bot check** appeared anywhere, over about 40 UI actions and 12 runs.

## 2. Models

### What the API key sees (`GET /v1beta/models`, 70 models)

| Model id | Name / blurb | Context in/out | Free API (his key) | UI (no key) |
|---|---|---|---|---|
| gemini-4-neon | Gemini 4 Neon, "frontier-level, fast end-to-end task completion" (UI default) | 1M / 65k | **0** | works, 7.4 s |
| gemini-4-carbon | "our most intelligent frontier model, long-horizon agentic" | 1M / 32k | **0** | **gated** (Ultra or API key) |
| gemini-4-argon | retired | | 404 "use carbon" | |
| gemini-4-hydrogen | "efficient, cutting-edge, coding and agentic" | 1M / 65k | 5 RPM / 20 RPD | works, 7.3 s |
| gemini-pro-latest, 3.1-pro-preview, 2.5-pro | Pro | 1M / 65k | **0** | pro-latest works, 7 s |
| gemini-3.8-flash | "most intelligent Flash" | 1M / 65k | 5 RPM / 20 RPD | works, 6.7 s |
| gemini-3.7 / 3.6 / 3-flash | Flash | 1M / 65k | 20 RPD each | not run |
| gemini-3.5-flash-lite, 3.1-flash-lite | Flash-Lite | 1M / 65k | 15 RPM / 500 RPD | works, 2.2 s |
| gemini-3.1-flash-image (Nano Banana 2) | image | 65k | **0** | works, 10.9 s |
| gemini-nano-banana-3 | image, with transparent backgrounds and layers | 131k | **0** | works, about 13 s |
| gemini-3.8-flash-tts, 3.8-flash-lite-tts | TTS | 8k | works over the API, about 3 s | `/generate-speech` page |
| gemini-4-live, 3.8-live, 3.1-flash-live-preview | Live (bidi) | 131k | not tested | `/live` page |
| genie-4 | real-time world model | | "AI Studio only, API coming soon" | |
| gemma-4-31b-it, 26b-a4b | Gemma 4 | 262k / 32k | 503 high demand | |
| lyria-3.5 / realtime, deep-research-*, antigravity-preview-*, embeddings | | | not tested | |

No Veo model is listed for this key. Build offers "Generate video from text" and "Animate images into video" chips, which were not tried (likely paid).

### Rate Limit page (project "Learn", free tier, `2026-12-14T18-49-19-859Z-2chs.jpg`)

The page shows a red banner: "You have reached a rate limit."

| Model | RPM | TPM | RPD |
|---|---|---|---|
| 3.6 Flash | 5/5 | 16k/250k | 23/20 |
| 3.1 Flash Lite | 15/15 | 30k/250k | 120/500 |
| 3 Flash | 3/5 | 5k/250k | 23/20 |
| 3.8 Flash | 2/5 | 3k/250k | 8/20 |
| 3.5 Flash Lite | 4/15 | 16k/250k | 57/500 |
| Hydrogen | limit 5 | limit 250k | limit 20 |

Search grounding has a 1.5k RPD limit. Usage over 28 days: 359 requests, 552k tokens in, 252k out.

Note: the only key listed is `...glfM`, project "Learn". **His `GEMINI_API_KEY` is a different key, in a project that is not imported**, so this page may not reflect it. Keys are created at `/api-keys`, and billing at "Set up billing". Neither was touched.

### Run settings (UI)

- **Text models:**
  - Thinking level dropdown. Defaults: Neon High, Hydrogen High, Carbon Medium, 3.8 Flash Medium, Flash-Lite Minimal. There is no token-budget field.
  - System instructions.
  - Tools: Structured outputs (JSON schema dialog, with a code editor and a visual editor), Code execution, Function calling, Search grounding (on by default), URL context. The Flash models also have Maps grounding.
  - Advanced settings: Media resolution, Safety settings, stop sequences, Output length (65536). **There is no temperature or top-P slider for the Gemini 4 or 3.8 text models.**
- **Nano Banana 2:**
  - Output format (images and text, or images only)
  - **Temperature (1)**, aspect ratio, resolution 1K
  - thinking level, Search and Image search grounding
  - Top P 0.95, output length
  - (`2026-12-14T19-09-55-998Z-nejl.jpg`)
- **Nano Banana 3:** adds 2K resolution, background (Auto, Opaque or Transparent) and an Upscale button on results.
- **Live (`/live`):** Gemini 4 Live, with voice, media resolution, proactive video, function calling and Search.
- **Speech (`/generate-speech`):** 3.8 Flash TTS, with voice design and two speakers.
- **Model by URL:** `https://aistudio.google.com/u/1/prompts/new_chat?model=<id>` selects the model, with no picker clicks. An unknown id falls back to Neon.

## 3. Chat / prompt runs (UI, measured)

The same prompt went to each model ("In 3 sentences: why do hash maps have O(1) average lookup?"):

| Model | UI-reported time | Poll-detected done |
|---|---|---|
| Neon (High) | 7.4 s | 8.2 s |
| Hydrogen | 7.3 s | 8.0 s |
| Pro Latest | 7.0 s | 8.0 s |
| 3.8 Flash | 6.7 s | 7.9 s |
| 3.5 Flash-Lite | 2.2 s | 3.8 s |
| Carbon | gated dialog | n/a |

API for comparison: Hydrogen 5.1 s, Flash-Lite 3.6 s, 3.8 Flash once 38 s.

Other runs:

- **Multi-turn on Neon:** a follow-up ("tiny Python example") took 11.7 s.
- **Saved prompt URL:** after the first run, the URL changes from `new_chat` to `/prompts/<driveId>`, here `13dDLO505TNoqEmsTF52fdp8Bju-_bbmP` (created by me).
- **Reopen and continue:** reopening that URL later and asking "What was my first question?" worked, and the same turn ran grounded search. It took 24.8 s and gave 8 numbered citations plus the search queries used.
- **Streaming in the DOM:** the model "thinks" first (collapsed "Thought" panel). The answer text then lands in a burst over the last 1–1.5 s. Plan to read only the final answer.
- **Code blocks** in answers render collapsed ("Generating code / Show code"), so `get_page_text` does not include the code body. Use the block's copy button. With structured output, the JSON is shown in a code viewer, also missing from page text. **Its copy icon puts the exact JSON on the clipboard**; tested with a 3-fruit schema on Flash-Lite in 2.7 s.

### Get code dialog (`2026-12-14T19-08-37-694Z-i78m.jpg`, `...19-09-12-672Z-mo9a.jpg`)

- Languages: Python, TypeScript, Java, Go, REST.
- The code now uses the **Interactions API**: `client.interactions.create(model=..., input=..., tools=[{"type":"google_search"}], generation_config={"max_output_tokens":65536,"thinking_level":"medium"})`.
- The REST form is `POST https://generativelanguage.googleapis.com/v1beta/interactions?key=$GEMINI_API_KEY`.
- It reads `GEMINI_API_KEY` from the environment, which is exactly his env var.
- The classic `models/<id>:generateContent` / `:streamGenerateContent` also works with the same fields (tested in pass 1).

## 4. Build (app builder)

### Small test: an animated pricing card in React

- Sent from `/apps`; the app is `/apps/ccda1aee-ea74-4222-b8cb-031c98dfe5fd` (created by me).
- The model was **Gemini 4 Neon**, "Ran for 53 s". Done was detected at about 60 s, when "Stop generating" turned back into "Send".
- The preview showed 3 tiers, a monthly/yearly toggle with "-20%", and hover lift (`2026-12-14T19-13-04-452Z-99rn.jpg`).
- **Files:**
  - `index.html`, `metadata.json`, `package.json`, `tsconfig.json`, `vite.config.ts`
  - `.env.example`, `.gitignore`, `README.md`
  - `src/main.tsx`, `src/App.tsx`, `src/index.css`, `src/components/PricingCards.tsx` (11.5 KB)
  - Stack: Vite 8, React 19, Tailwind 4, motion, lucide, and `@google/genai` preinstalled.
- **Export menu** (Code view, then "Export", `2026-12-14T19-13-45-390Z-5bg3.jpg`): Export to Antigravity, Push to GitHub, **Download as .zip**.
- **Download quirk (since fixed):** at first, Edge's ask-where-to-save prompt left the zip as `Unconfirmed NNN.crdownload`. The bytes were complete: 19 KB, `testzip` OK. The owner then turned the prompt off, and downloads now complete on their own (see the bodycam test).
- **Local check** in `C:\coding\_scratch\aistudio-pricing\`: plain `npm install` failed with ERESOLVE (esbuild peer conflict between vite 8 and @tailwindcss/vite). `npm install --legacy-peer-deps` worked, and `npm run build` succeeded in 0.84 s with a 353 KB JS bundle.
- **Other workspace controls:**
  - Preview / Artifacts / Code toggle, device preview, URL path, reload, full screen, debug panel.
  - "Copy app", Remix, Share, Publish. Publish was **not touched**.
  - A follow-up box (`textarea "Make changes, add new features, ask for anything"`) and suggestion chips.
- **Comma gap:** the Build home prompt box is not exposed as a textbox, so `read_page` gives it no ref and `type` cannot target it. What works: click it by x/y, then paste with Ctrl+V. Per-key typing works but is fragile, and `+` is not a known key. The follow-up box in a project *is* a normal textarea.

### Headline test: the Three.js bodycam simulator

- **Prompt:** 409 words / 2.6k characters covering everything requested:
  - head-bob and sway, fisheye, chromatic aberration, grain, vignette, motion blur, exposure flicker;
  - REC / timestamp / battery / GPS HUD, Night and IR modes, flashlight;
  - a procedural city, WASD with pointer lock, footstep hooks;
  - EffectComposer with custom GLSL, 60 fps, a modular TypeScript layout and a README.
- **How it was sent:** pasted into the Build home box (clipboard, then Ctrl+V).
- **App:** `/apps/766ae243-da1e-4216-b95b-fd872346aa33`, "Web Bodycam Simulator", model **Gemini 4 Neon**.
- **Time: "Ran for 7m 54s"** (worked 7m 55s, of which 7m 20s was thinking).
  - Progress showed live as "Edited N files", climbing 5 → 27.
  - The final plan checklist: config, city and props, chest-cam movement and collision and audio, GLSL pipeline, engine plus debug panel plus HUD, docs and verify build.
- **Result:** 36 files, 277 KB.
  - `src/core` (bodycamSim 17 KB, debugGui, loop, renderer)
  - `src/fx`: barrelDistortion, chromaticAberration, exposure, grainNoise, motionBlur, vignette, pipeline, plus rainDrops after the follow-up
  - `src/world`: cityGenerator 30 KB, props 20 KB, textures 15 KB, prng, plus rainSystem after the follow-up
  - `src/player`: controls, headBob, collision
  - `src/hud`: BodycamHud, StartOverlay
  - `src/audio/footsteps.ts`, `config.ts`, README 10 KB, `bun.lock`
- **Preview** (`2026-12-14T19-24-56-293Z-31el.jpg`): a convincing night city with lit windows, a fisheye wall, grain and vignette, and a HUD with "● REC", battery 94%, timestamp, "AXON BODY 4 - X81234", GPS, heading and speed, plus a lil-gui "Bodycam FX & Debug (H)" panel.
- **Follow-up 1** ("add rain, wet streets, lens raindrops that bead, run and refract, toggle R"):
  - Ran for 3m 53s, with a checklist of 4 tasks.
  - The turn footer shows **"13 files"** (a menu listing the changed files), **"View changes"** and **"Restore to this version"**.
  - Preview after the edit (`2026-12-14T19-34-11-897Z-ky71.jpg`): wet reflective street, rain, refracting lens droplets, HUD "RAIN".
- **Follow-up 2** ("device ID to X99999, REC blink twice as fast, nothing else"): Ran for 19 s, "Edited 2 files".
- **Export and diff:**
  - v2 is the zip after follow-up 1; v3 is the zip after follow-up 2.
  - Diff from v2 to v3: **exactly 2 files changed**, matching "Edited 2 files".
    - `src/config.ts` line 212: `X81234` → `X99999`
    - `src/index.css` line 43: `1.1s` → `0.55s`
  - Nothing was added or removed.
  - A third export with no edit in between had **byte-identical file contents**; only the zip entry timestamps (export time) differ.
- **Local check** in `C:\coding\_scratch\aistudio-bodycam\` (v3 extracted; the v2 copy is `bodycam-v2-snapshot\`):
  - plain `npm install` OK;
  - `npm run build` OK in 1.2 s, with one 910 KB chunk (warning only);
  - `npm run lint` (`tsc --noEmit`) clean.
- **Downloads now land automatically.** After the owner set Edge `download.prompt_for_download=false`, Export → "Download as .zip file" saved `C:\Users\vishu\Downloads\web-bodycam-simulator (2).zip` (282,128 bytes) at once. Comma's click result said "Downloaded <path> (<bytes>)", with no prompt.
  - The name is `<app-slug>.zip`, and Edge uniquifies repeats as ` (n)`.
  - The 3 earlier "Unconfirmed *.crdownload" files were the stuck prompts. Their bytes were complete, and I used copies of them for v2 and v3.

### Build: what the page exposes (evidence for syncing)

- **The project id persists:** `/apps/<uuid>`. Reopening it in a new tab works, even while a build is still running server-side.
  - `?showCode=true` opens straight into Code view.
  - `?showPreview=true&showAssistant=true` is the default view.
- **Export menu** (`button "Export options"`, which opens a portaled menu that is not in `read_page`, `2026-12-14T19-33-11-218Z-un8t.jpg`):
  - Export to Antigravity ("Open in Antigravity");
  - Push to GitHub ("Sync to a repository");
  - **Download as .zip file** ("Standard project archive").

  The zip holds the **full project** (all 36 files, including `bun.lock`, `.env.example` and `metadata.json`).
- **Code view:**
  - A file explorer with folders, and an editor with tabs that opens only the files the last turn touched.
  - The editor is a single `textarea[textbox] "Editor content"`, a Monaco-style virtualized editor: page text holds only the visible lines.
  - Comma has **no page-script tool** (its tools are click, type, key, scroll, read_page, get_page_text, screenshot, download and the gemini_* tools), so `window.monaco.editor.getModels()` could not be checked. I did not try to work around that.
  - Reading every file without clicking is therefore **not possible today**. Per file, it would mean click, then select all, then copy, then the clipboard, which is slow and clobbers the clipboard.
  - The zip is the reliable method.
- **Change signals in the DOM:**
  - **During** a turn: "Stop generating", and "Edited N files" counting up.
  - **After** a turn:
    - "Ran for Xm Ys";
    - a checklist of done tasks;
    - `button "<N> files"`, a menu listing the changed file **names** (basenames only, for example `config.ts`, `rainDropsPass.ts`, `README.md`);
    - `button "View changes"`, which opens "Viewing differences": a side-by-side diff per file with "+N lines changed", comparing any version to the current one (left starts at "Initial snapshot");
    - `button "Restore to this version"` (a checkpoint per turn).
  - These are good **triggers**: "Stop generating" disappearing, or a new turn footer appearing. The zip is the good **payload**.

## 5. Media

- **Images in the UI are free.**
  - Nano Banana 2: a teal comet icon in 10.9 s.
  - Nano Banana 3: the same icon in about 13 s (1.7k output tokens, 1k thinking), with Download, Fullscreen and Upscale buttons.
- **Images over the API:** limit 0 for every image model.
- **TTS over the API:** works free (about 3 s, WAV). The UI speech page exists and was not run.
- **Live:** page only, not run (it needs the mic).
- **Video:** no Veo model is listed for the key; not tested.

## 6. Automation suitability

- **Selectors:** Angular Material with stable aria names.

  | Purpose | Selector |
  |---|---|
  | Prompt box | `textarea "Enter a prompt"` |
  | Send / done state | `button "Run Ctrl"` (disabled when empty), which becomes `button "Stop"` while running |
  | Run settings | `button "Get code"`, `mat-select "Thinking Level"`, `button[switch]` per tool with `[checked]` |
  | Structured output | `button "Edit JSON schema"`, then dialog `textarea "Enter a JSON schema"` and `button "Save the current schema"` |
  | Build send / done | `button "Send"` / `button "Stop generating"` |
  | Build progress | the "Edited N files" counter |
  | Build views | radios "Preview" / "Artifacts" / "Code" |
  | Build export | `button "Export options"` |

- **Done detection:**
  - Chat: Run turns into Stop, then back to Run (disabled once the box is empty), and the answer footer gains `· <n>s`.
  - Build: "Stop generating" goes away for two polls in a row (20 s).
- **Extracting results:**
  - Plain text answers come from page text.
  - Code and JSON come from the block's copy button plus the clipboard.
  - Images come from the Download button, or the image `src`.
  - Build projects come from the zip export.
- **Quirks:**
  1. Portaled menus (the export menu) are not in `read_page`, so they need x/y clicks.
  2. Edge's download prompt held zips as "Unconfirmed" until the owner set `download.prompt_for_download=false`. Fixed.
  3. **The agent tab was taken over:** in the middle of the bodycam build, agent tab `tmxnn1wqkdxbs` was found showing primevideo.com (probably the owner using that window). The build kept running server-side, and reopening the app URL in a new tab resumed watching.
- **Rate limits:**
  - The API free tier is tight and has no Pro or images.
  - The UI has no visible counters. No UI limit was hit in this session (about 12 runs plus 2 builds), so the real UI caps are still unknown.

## 7. Integration design

### 7.1 Principles

- AI Studio's **UI** (via Comma) is the free source of Neon and Pro chat, images, grounded answers, structured output and Build.
- The **API** (existing `gemini` provider, `GEMINI_API_KEY`) is the fast lane for what its free tier covers: Hydrogen, the 3.x Flash models, Flash-Lite and TTS. It is also the fallback when the UI is busy or drifts.
- Gemini web (Neon on gemini.google.com) is retired as a provider, per the owner. Keep its Comma code until the AI Studio driver is proven, then remove it.
- The architecture mirrors `neon-direct-and-fast.md`. Logic lives in Comma (JS) plus the bridge; Asterick is a thin SSE client.

### 7.2 Comma side (new files next to `comma/lib/gemini-*.ts`)

- **`aistudio-page.ts`:** selectors and readers, written as data so drift is a one-file fix.
  - `openChat(model)` navigates to `prompts/new_chat?model=<id>`, or to `prompts/<id>` to continue.
  - `setThinking(level)`, `setTools({search, code, url, structured: schema})`, `setSystem(text)`.
  - `send(text)` types into `textarea "Enter a prompt"` and clicks `Run`.
  - `waitDone()` polls Run/Stop at 300 ms and reads the `· Ns` footer.
  - `readAnswer()` returns text from the last model turn. It expands collapsed code with "Show code", or uses copy plus clipboard. It also returns citations and the prompt URL.
  - `readJson()` uses the copy button plus the clipboard (or reads the code viewer model when that is exposed), then `JSON.parse`, then validates against the schema.
  - `readImages()` downloads each image (Download button) into the bridge's picture folder.
- **`aistudio-build.ts`:**
  - `newApp(prompt, attachments)` clicks the home box by x/y, pastes, and sends. The URL becomes `/apps/<uuid>`.
  - `followUp(text)` uses the textarea.
  - `waitBuilt()` watches for "Stop generating" to vanish twice in a row, and streams "Edited N files" as progress.
  - `exportZip()` opens Code, then Export, then Download .zip, and reads the saved path from Comma's click result (`Downloaded <path> (<bytes>)`, from `watchDownloads` in `downloads.ts`).
  - `fileTree()` reads it from the zip.
  - Never call Publish, Deploy or Share.
- **Queue and pacing:** reuse `gemini-queue.ts`. Allow one chat lane and one build lane, a per-model daily soft cap that starts conservative (for example 50 runs a day overall) until the real UI limits are known, a backoff on any quota dialog ("Unlock", "rate limit"), and a CAPTCHA pause (stop, notify, never solve).
- **Tab ownership:** pin the agent tab, verify the hostname before every action, and reopen the saved URL if the tab was taken over (seen in this session).

### 7.3 Bridge (jobs API)

- `POST /v1/aistudio/chat`: SSE with `progress` / `delta` / `done` / `error`, the same contract as `/v1/gemini/chat`.
  - Inputs: `{model, messages, system, thinking, tools, schema, continueUrl}`.
  - `done` carries `{text, json?, citations[], promptUrl, uiSeconds}`.
- `POST /v1/aistudio/image`: `{model: nano-banana-2|3, prompt, aspect, resolution, transparent, inputImages[]}` returns picture files, matching the existing `/images/generations` shape.
- `POST /v1/aistudio/build`: `{prompt, attachments, appUrl?}` (an `appUrl` means a follow-up). Progress events carry the "Edited N files" count. `done` carries `{appUrl, zipPath, files:[{path,size}], previewShot}`.
- Shared caps and usage go in `gemini-web.ts`'s counters, renamed to cover AI Studio.

### 7.4 Asterick side

- **Provider ids:**
  - `comma:aistudio:<model>`, for example `comma:aistudio:gemini-4-neon`, `comma:aistudio:gemini-pro-latest`, `comma:aistudio:gemini-3.8-flash`.
  - Images: `comma:aistudio-image:nano-banana-3`.
  - Build: `comma:aistudio-build`.
  - Add these as `providers/aistudio.rs`, a copy of `comma.rs` with the new endpoint. Reuse `gemini_reply.rs` for parsing and `image.rs` for pictures.
- **Picker:** add an "AI Studio" group with Neon (default "best"), Pro, 3.8 Flash and Flash-Lite. Gemini (web) entries are removed.
- **Router steps:**

  | Kind of request | First choice | Then |
  |---|---|---|
  | "best" | `comma:aistudio:gemini-4-neon` | API `gemini-4-hydrogen` |
  | "fast" | API `gemini-3.5-flash-lite` | `comma:aistudio:gemini-3.5-flash-lite` |
  | replies and judging | API Hydrogen or Flash-Lite, with `responseSchema` | AI Studio structured output (UI) when the API is out of quota |
  | images | `comma:aistudio-image:nano-banana-3` | `nano-banana-2` |
  | TTS | API `gemini-3.8-flash-tts` | |

- **Chat UI:**
  - **Structured output** shows as a typed JSON card (collapsible tree, copy, schema name), validated before display.
  - **Images** show as the existing image cards, using the picture-file path from the bridge.
  - **Build results** show as a **project card**:
    - the title and app URL ("Open in AI Studio");
    - a file tree with sizes;
    - a preview screenshot, plus a live Preview button that runs `npm i --legacy-peer-deps && npm run dev` in a scratch folder, local only;
    - "Save to folder", which unzips into a chosen project path;
    - "Ask for changes", which runs a follow-up and creates a new card version.
  - Reuse `canvas.rs` `Canvas` / `CanvasFile` for the file list, so the edit tools can work on the files after "Save to folder".
- **Citations:** grounded answers carry the numbered source list, so they render as footnotes.

### 7.4b Build sync: a quiet export → diff → apply pipeline

**The owner's standing approval covers AI Studio exports only. The flow runs fully automatically, with no confirm prompts.**

**Extraction method: zip export.** Reasons:

- It is the full project in one download (tested: 36 files / 282 KB in about 1 s).
- Its contents are deterministic, so an unchanged project gives identical bytes.
- It needs no clipboard and no per-file clicks, and it survives editor virtualization.

The alternatives:

- *Reading Monaco models* would be ideal, but Comma has no page-script tool. Adding one is an owner and security decision, so it is not assumed here.
- *Per-file copy* is slow, clobbers the clipboard, and is a last resort.
- *Push to GitHub* needs OAuth and repository setup inside AI Studio, which is an owner action. It is also coarser: you see only the commits AI Studio makes.

**State per AI Studio project** (in Asterick's store, for example `data/aistudio/projects.json`):

```json
{ "appId": "766ae243-…", "url": "https://aistudio.google.com/u/1/apps/766ae243-…",
  "slug": "web-bodycam-simulator", "folder": "C:\\coding\\aistudio\\web-bodycam-simulator",
  "lastSync": "2026-12-15T01:05:00+05:30", "lastTurn": "Ran for 19s",
  "snapshot": { "src/config.ts": "sha256…", "…": "…" }, "snapshotTree": "sha256 of sorted path:hash list",
  "autoPush": false, "remote": null }
```

- The **synced folder** is `C:\coding\aistudio\<slug>\`. It is git-initialised on the first sync, with `.gitignore` taken from the export plus `node_modules/` and `dist/`.
- The **snapshot** is kept as a list of per-file sha256 hashes over the *contents*, never the zip bytes, because zip timestamps change on every export. The last export's files are also kept under `data/aistudio/<appId>/base/` as the merge base.

**Trigger:**

1. **Automatic:** when the Build driver sees a turn finish ("Stop generating" gone twice and a new footer present).
2. **On demand:** "Sync now" on the project card, or the `aistudio_sync` tool.
3. **Optional cheap pre-check:** read the turn footer's `"<N> files"` menu. If there is no new turn since `lastTurn`, skip the export.

**Pipeline** (bridge or Asterick; Comma only clicks):

1. Comma opens `/apps/<id>?showCode=true`, clicks `Export options`, then "Download as .zip file". It reads the saved path from the click result (`Downloaded C:\Users\vishu\Downloads\<slug> (n).zip (bytes)`).
2. Asterick unzips into staging (`data/aistudio/<appId>/staging/<ts>/`), with zip-slip protection: reject absolute paths and `..`. It then deletes the downloaded zip.
3. It hashes the staging files and diffs them against the snapshot. The result is added, removed and modified files, with renames inferred when a removed hash equals an added hash. Line diffs come from `similar` or `diffy` in Rust.
4. **No-op:** if the tree hash is unchanged, it updates `lastSync` and stops (verified: an unchanged export has identical contents).
5. **Conflict check** per changed file: compare the synced folder's current file with `base/`.
   - If the local copy equals base (not edited locally), it applies the new version.
   - If it differs (the owner edited it locally), it **does not overwrite**. It writes `<file>.aistudio` next to it and flags a conflict. A three-way merge with `git merge-file` is an optional later step.
   - Files deleted upstream are removed locally only if unchanged locally; otherwise they are flagged.
6. **Apply and commit:** it writes through Asterick's existing write-file permission path. For this folder that is a standing allow, so there is no prompt. Then `git add -A && git commit -m "AI Studio sync: <turn summary> (+a ~m -d): file1, file2…"`, with the turn's "Updated the HUD…" text in the body.
7. **Push** (`git push`) runs only when `autoPush` is on for that project and a remote is set.
8. It updates `snapshot`, `base/` and `lastSync`, and emits an event to the chat.

**Asterick UI: the project card**

- The header shows the project title, an "Open in AI Studio" link, the last sync time, and the model and duration of the last turn.
- The changed-files list has +/- counts. Expanding a file shows its line diff (unified; side-by-side on wide screens). Conflicts appear in amber, with "Keep mine", "Take AI Studio" and "Open both".
- Buttons:
  - **Open folder**;
  - **Preview**, which runs `npm install` (retrying with `--legacy-peer-deps` on ERESOLVE) and then `npm run dev` with the background-process tool, and shows the local URL;
  - **Build check** (`npm run build` and `npm run lint`);
  - **Ask AI Studio for changes** (a follow-up turn, then auto-sync);
  - **Auto-push** toggle.
- History lists one row per sync commit, linked to the git commit.

**Edge cases**

| Case | Handling |
|---|---|
| Unchanged export | Same content hashes, so a no-op. Only `lastSync` is updated. |
| Renamed or moved file | Same hash, new path, so treat it as a rename (`git mv`). Otherwise delete plus add. |
| Deleted upstream | Remove it if unchanged locally; otherwise flag a conflict. |
| Large or binary assets | Hash and copy; no line diff, so show size and type. Warn above 10 MB. Never commit `node_modules`. |
| Lock files (`bun.lock`, 70 KB) | Apply, but collapse them in the diff card. |
| Failed download ("still running", "No download started", or a 0-byte zip) | Retry once after 10 s, then mark "sync failed" on the card. Leave the folder untouched. |
| Logged out (redirect to accounts.google.com, or no `Export options`) | Pause syncing and notify the owner. Never type credentials. |
| CAPTCHA or "unusual traffic" | Pause and notify. Never solve it. |
| UI drift (selector miss) | Fail closed, log a screenshot, and fall back to "manual export" (the owner clicks Export; Asterick watches Downloads for `<slug>*.zip` and runs the same pipeline). |
| Turn still running | Never export mid-turn. Wait for the done signal. |
| Owner-edited files in staging | Not possible: staging is always fresh. Conflicts are judged only against `base/`. |
| Two projects with the same slug | Append a short app-id suffix to the folder. |
| Hostile paths in the zip | Reject `..`, absolute and drive paths (zip-slip). |

**Comma permissions this needs:**

- The aistudio.google.com site allow (done by the owner).
- Edge `prompt_for_download=false` (done by the owner).
- Comma's per-host "automatic downloads" checkbox (side panel, "This site", backed by `setAutoDownloads` → `chrome.contentSettings.automaticDownloads`). That checkbox only matters for **multiple** downloads from one page. A single zip per click worked without it. It is the owner's panel setting, and I did not flip it.

### 7.5 API vs UI

| Need | Use | Why |
|---|---|---|
| Fast chat, replies, judging, classification | API Flash-Lite (500 RPD) / Hydrogen (20 RPD) | 1–5 s, no browser, real `responseSchema` |
| Best-quality chat, research with citations | UI Neon or Pro | API limit 0; grounding 429 on the API |
| Images | UI Nano Banana 3 / 2 | API limit 0 |
| Big projects | UI Build | there is no API equivalent; zip export |
| TTS | API | free and fast |
| Carbon | neither (needs Ultra or a paid key) | |

### 7.6 Risks and fallbacks

- **UI drift.** Keep selectors in one data file, add a daily smoke test (one Flash-Lite run plus one schema run), and fall back to the API on a selector miss.
- **Unknown UI quotas, and the Carbon-style "Unlock" dialog.** Detect the dialog text, mark the model as out for the day, and step down (Neon → Pro → 3.8 Flash → API).
- **ToS and account risk.** This is automated use of a consumer UI on his main Google account. Keep volume human-like, use one lane, never run in parallel, and keep the API as the default for bulk work.
- **Clipboard use** (JSON and code copy) overwrites his clipboard. Prefer reading the code viewer's DOM or model when Comma can, and restore the clipboard afterwards.
- **Downloads:** they depend on Edge's `prompt_for_download=false`, which is now set. A Comma result of "Download still running" or "No download started" counts as a failed export: retry once, then flag it.
- **Build output may need `--legacy-peer-deps`.** Keep that flag in the local preview runner.
- **Tab takeover by the owner.** Check the host before every action, and re-open the saved URL.
- **Never publish or deploy.** Add a hard deny in `aistudio-build.ts` for Publish / Deploy / Share / "Set up billing" / "Create API key".

### 7.7 Phased build plan (for Opus)

1. **Phase 1, chat (2–3 days).**
   - Comma: `aistudio-page.ts` with open, send, done and read text, plus `/v1/aistudio/chat`.
   - Asterick: `providers/aistudio.rs`, picker group, router steps.
   - Tests: fake-page fixtures like `gemini-fake-page.ts`, and a live smoke test on Flash-Lite.
   - Remove the gemini-web provider from the picker.
2. **Phase 2, structured output and grounding.** Schema dialog automation, `readJson` with validation, the JSON card, and citation footnotes. Route judging to the API first and the UI second.
3. **Phase 3, images.** `/v1/aistudio/image`, picture-file download, image cards, transparent-background option, and input images (attach button).
4. **Phase 4, Build.**
   - `aistudio-build.ts`: new app, follow-up, wait, zip export.
   - `/v1/aistudio/build`.
   - The project card with tree, screenshot, Save to folder, local Preview runner and follow-up versions.
   - A hard deny-list for publish and deploy.
   - The quiet sync pipeline from 7.4b: export, then diff against the snapshot, then auto-apply to `C:\coding\aistudio\<slug>\` with a git commit, conflict flags and optional auto-push. Plus the `aistudio_sync` tool and the project card diff view.
5. **Phase 5, hardening.** Quota and Unlock detection, daily caps, CAPTCHA pause, tab ownership checks, the selector smoke test, and retiring the Gemini web code from Comma once AI Studio has been stable for a week.

## 8. Cleanup record (things I created)

- Prompts: `prompts/13dDLO505TNoqEmsTF52fdp8Bju-_bbmP` (Neon hash-map chat), plus auto-saved chats: "Understanding Hash Map Lookup Speed" (3.8 Flash), "Teal Comet Flat Icon", a Nano Banana 3 chat, "Fruit Colors List", and the Hydrogen, Flash-Lite and Pro runs.
- Apps: `/apps/ccda1aee-ea74-4222-b8cb-031c98dfe5fd` (Pricing Tiers) and `/apps/766ae243-da1e-4216-b95b-fd872346aa33` (bodycam).
- Local: `C:\coding\_scratch\aistudio-pricing\`, `C:\coding\_scratch\aistudio-bodycam\`, `C:\coding\_scratch\bodycam-v2.zip` / `bodycam-v3.zip`, and in Downloads `web-bodycam-simulator (2).zip` plus 3 stale `Unconfirmed *.crdownload` files (safe to delete).
- Nothing was deleted from AI Studio. These are kept for the owner to inspect, and are safe to delete.
