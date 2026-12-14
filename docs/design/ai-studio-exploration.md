# Google AI Studio exploration (vs Neon)

Date: 2026-12-15. Explorer agent, through Comma (`client: explorer`) in the owner's signed-in Edge (account `/u/1`), plus direct Gemini API calls with `GEMINI_API_KEY` (value never printed).

Status: **partial.** Comma refuses click and type on aistudio.google.com (`Refused: clicking and typing are not allowed on aistudio.google.com ... use "This site"`). Navigate, read_page, get_page_text and screenshot work. So nothing could be run in the UI yet: no UI prompt timings, no Build project, no media runs, no Get code dialog. Everything below is from reading pages and from the API. Sections marked **TODO (needs site allowed)** are left for a second pass.

Screenshots (all under `C:\Coding\asterick\jobs\data\comma-shots\explorer\`):

- `2026-12-14T18-48-52-571Z-g115.jpg`: his prompt, Gemini 4 Neon, run settings panel.
- `2026-12-14T18-49-19-859Z-2chs.jpg`: Rate Limit page (free tier, project "Learn").
- `2026-12-14T18-54-57-666Z-iu4a.jpg`: new chat with Neon settings.
- `2026-12-14T18-55-10-127Z-q1vn.jpg`: Build home page.

## 1. Models

### What the API key sees (`GET /v1beta/models`, 70 models)

| Model id | Name | Context in/out | Free API tier on his key |
|---|---|---|---|
| gemini-4-neon | Gemini 4 Neon ("frontier-level", default in his prompt) | 1M / 65k | **limit 0** (paid only) |
| gemini-4-carbon | Gemini 4 Carbon ("our most intelligent frontier model, long-horizon agentic") | 1M / 32k | **limit 0** |
| gemini-4-argon | (retired) | | 404 "no longer available to new users, use carbon" |
| gemini-4-hydrogen | Gemini 4 Hydrogen ("efficient, cutting-edge, coding and agentic") | 1M / 65k | works; 5 RPM / 20 RPD |
| gemini-pro-latest, gemini-3.1-pro-preview, gemini-2.5-pro | Pro line | 1M / 65k | **limit 0** |
| gemini-3.8-flash | "most intelligent Flash" | 1M / 65k | works; 5 RPM / 20 RPD |
| gemini-3.7-flash, gemini-3.6-flash, gemini-3-flash-preview | Flash | 1M / 65k | work; 20 RPD (3.6 and 3 Flash already used up today) |
| gemini-3.5-flash-lite, gemini-3.1-flash-lite | Flash-Lite | 1M / 65k | work; 15 RPM / 500 RPD |
| gemma-4-31b-it, gemma-4-26b-a4b-it | Gemma 4 | 262k / 32k | 503 "high demand" at test time |
| gemini-3.1-flash-image (Nano Banana 2), gemini-nano-banana-3, gemini-3-pro-image, gemini-3.1-flash-lite-image | image | 65k-131k | **limit 0** |
| gemini-3.8-flash-tts, gemini-3.8-flash-lite-tts, gemini-3.1-flash-tts-preview | TTS | 8k / 16k | work (about 3 s for one sentence, WAV) |
| gemini-4-live, gemini-3.8-live, gemini-3.1-flash-live-preview, native-audio | Live API (bidi) | 131k | not tested (rate page shows Live 30 RPM / 300 RPD for Transcribe) |
| genie-4 | real-time world model | | "AI Studio only, API support coming soon" |
| lyria-3.5, lyria-3-pro-preview, lyria-realtime-exp | music | | not tested |
| deep-research-preview/-max-04-2026, antigravity-preview-* | agents | | not tested |
| gemini-embedding-2, gemini-embedding-001 | embeddings | | not tested |

No Veo model is listed for this key.

### Rate Limit page (project "Learn", free tier)

The page shows a red banner: "You have reached a rate limit. Set up billing...". Peak use over 28 days:

| Model | RPM | TPM | RPD |
|---|---|---|---|
| Gemini 3.6 Flash | 5/5 | 16k/250k | 23/20 |
| Gemini 3.1 Flash Lite | 15/15 | 30k/250k | 120/500 |
| Gemini 3 Flash | 3/5 | 5k/250k | 23/20 |
| Gemini 3.8 Flash | 2/5 | 3k/250k | 8/20 |
| Gemini 3.5 Flash Lite | 4/15 | 16k/250k | 57/500 |
| Gemini Transcribe 1 (Live) | 0/30 | 0/100k | 0/300 |
| Gemini 4 Hydrogen (chart) | limit 5 | limit 250k | limit 20 |

Search grounding chart: 1.5k RPD limit.

Usage page: 359 requests, 552k input and 252k output tokens in 28 days.

API Keys page: one key, `...glfM`, project "Learn" (gen-lang-client-0097788302), free tier. **His `GEMINI_API_KEY` is a different key** (it does not end in glfM). It belongs to a project that is not imported into AI Studio, so the Rate Limit page above may not be his env key's project. Keys are created at `/api-keys` → "Create API key", and billing at "Set up billing" (neither touched).

### Run settings per model (read from `prompts/new_chat?model=<id>`)

- Text models (Neon, Carbon, Hydrogen, 3.8 Flash, 3.5 Flash-Lite) have:
  - **Thinking level** dropdown. Defaults: Neon High, Hydrogen High, Carbon Medium, 3.8 Flash Medium, Flash-Lite Minimal. There is no token "budget" field in the panel.
  - System instructions.
  - Tools: Structured outputs (JSON schema editor), Code execution, Function calling, Grounding with Google Search, URL context. The Flash models also have Grounding with Google Maps.
  - Advanced settings (collapsed; temperature etc. are presumably there; **TODO**).
- Image models:
  - Nano Banana 3: output format (images and text, or images only), aspect ratio, resolution 2K, background (Auto, Opaque or **Transparent**), thinking level, Search and Image search grounding.
  - Nano Banana 2: same, plus temperature, at 1K.
- Live (`/live`): Gemini 4 Live, with voice ("Fola"), media resolution, thinking Minimal, proactive video, session context, function calling, and Search. You can call by voice, share your screen or stream a webcam.
- Speech (`/generate-speech`): Gemini 3.8 Flash TTS, with voice design, two-speaker dialog and preset personas.
- **URL trick:** `https://aistudio.google.com/u/1/prompts/new_chat?model=<id>` opens a new chat with that model already selected. This works even for ids that are not in the list (an unknown id falls back to Neon).
- The composer shows a `key_off` "No API key selected" button. His prompt was run on Neon in the UI (the "hy" turn at 12:16 AM), even though Neon has a free API limit of 0. So **UI runs appear to use AI Studio's own free quota, not the API key's.** UI limits are not shown anywhere; **TODO**: test them.

## 2. Chat / prompt runs

### API (measured, streamed SSE, same 3-sentence prompt)

| Model | First text | Total | Notes |
|---|---|---|---|
| gemini-4-hydrogen (High) | 3.8 s | 5.1 s | 573 thought tokens |
| gemini-4-hydrogen (thinkingLevel low, "Reply: ok") | 2.9 s | 2.9 s | 17 thought tokens |
| gemini-3.8-flash | 37.7 s | 38.2 s | an outlier; 499 thought tokens |
| gemini-3.7-flash ("ready") | 3.7 s | 3.7 s | |
| gemini-3.5-flash-lite | 3.0 s | 3.6 s | no thinking |
| gemini-3.1-flash-lite ("ready") | 5.2 s | 5.2 s | |
| gemini-4-neon / carbon / pro | n/a | n/a | 429, free limit 0 |

API tools on gemini-3.5-flash-lite:

- Structured output (responseSchema): OK in 1.3 s.
- Code execution: OK in 3.3 s.
- URL context: OK in 4.2 s.
- Multi-turn with a system instruction: OK in 3.1 s (remembered "Pixel").
- **Google Search grounding: 429** on Flash-Lite, Hydrogen and 3.7 Flash. The error names no quota metric, so grounding on this key is blocked or used up today.

The UI chat, multi-turn, reopening a prompt URL and DOM streaming are **TODO (needs site allowed)**.

What the DOM read shows so far:

- Stable aria labels: `textarea "Enter a prompt"`, `button "Run Ctrl"` (disabled while empty), `button "Get code"`, `button "New chat"`, model card button `"Gemini 4 Neon gemini-4-neon ..."`, `mat-select "Thinking Level"`, and `button[switch]` toggles named per tool with a `[checked]` state.
- Prompts persist at `/prompts/<driveId>` and are saved to Drive. History is at `/library` and holds 2 prompts: "Greeting and Offer for Help" and "Vercel-Style Dev Forum With Animation."

## 3. Build (app builder)

Read only. `/apps` ("Build your ideas with Gemini") has:

- A prompt box with "Default mode", "Surprise me", attachments and voice.
- Starter chips: Android app, editable layers, game, deep research, Three.js, XR Blocks.
- Workspace connectors: Drive, Sheets, Gmail, Calendar, Docs, Slides, Tasks, Chat, Forms, Keep, Meet, Contacts.
- Capability chips: TTS, music, database and auth, SQL, voice, image to video, Search and Maps data, images, chatbot, video from text, and others.

His existing apps:

- UniKey Landing Page (Jul 2026)
- Virtual Workspace (Mar 2026)
- Gemini Creative Studio (Jan 2026)
- Selecta (Dec 2025)
- App (Dec 2025)

The gallery path is "Gallery" in the nav; `/apps/gallery` returns 404.

Creating a project, the files, the preview, export (zip or GitHub) and follow-up edits are **TODO (needs site allowed)**.

## 4. Media

- Images over the API: all image models return **limit 0** on the free tier. Image generation in the UI is **TODO** (the UI may allow it on the free tier, as it does for Neon).
- TTS over the API: works and is free (gemini-3.8-flash-tts and the flash-lite TTS model, about 3 s).
- Live: the `/live` page is described above. Not run (it needs the mic).
- Video: no Veo in the model list. Build offers "Generate video from text" and "Animate images into video" chips, which are probably paid. **TODO**.

## 5. Get code

The dialog is **TODO** (it needs a click). The API maps one to one onto the existing Asterick `gemini` provider:

- Base URL: `https://generativelanguage.googleapis.com/v1beta`, header `x-goog-api-key` from `GEMINI_API_KEY`. See `crates/core/src/providers/config.rs` and `gemini.rs`.
- Endpoints: `models/<id>:generateContent` and `:streamGenerateContent?alt=sse`.
- Request fields:
  - `generationConfig.thinkingConfig.thinkingLevel` (`low` was accepted)
  - `responseMimeType` and `responseSchema`
  - `tools: [{google_search:{}},{code_execution:{}},{url_context:{}}]`
  - `responseModalities: ["AUDIO"]` with `speechConfig` for TTS
  - `["IMAGE","TEXT"]` for images (paid)

## 6. Automation suitability (so far)

- **Bot checks:** no CAPTCHA was seen on any page. The account has a PRO badge and a "Redeem $80 in API credits" button (not clicked).
- **DOM:** Angular Material with good aria labels and roles (above). The model can be picked by URL (`?model=`), which avoids the picker entirely.
- **Answer-done detection:** not yet observed. The likely signal is the Run button changing back from Stop to Run. **TODO**.
- **Rate limits:** the API free tier is tight (5 RPM / 20 RPD for Hydrogen and the Flash models; 500 RPD for Flash-Lite) and has **no Pro, Neon, Carbon or images**. UI limits are unknown, but Neon was used in the UI for free.
- **Speed:** API Flash-Lite and Hydrogen answer in 3-5 s. That is far faster than Neon's web-app driving (tens of seconds per turn, per `neon-direct-and-fast.md`).

## 7. Recommendation (preliminary; revisit after the UI pass)

1. **API first, no UI automation, for everything the free tier covers.** Asterick already has the `gemini` provider on `GEMINI_API_KEY`. Use it for:
   - Fast chat and replies: `gemini-4-hydrogen` (thinkingLevel low or medium). Fall back to `gemini-3.7-flash`, then to `gemini-3.5-flash-lite` (500 RPD) when 20 RPD runs out.
   - Judging and classifying: `gemini-3.5-flash-lite` with `responseSchema`.
   - TTS: `gemini-3.8-flash-tts`.
2. **What the free API cannot do:** Neon, Carbon or Pro quality, image generation, and (today) Search grounding. These still need a UI. Keep Neon (gemini.google.com) for now as the provider for "best model", images and Canvas. Decide between Neon and an AI Studio UI driver only after the UI pass measures AI Studio's UI limits and answer-done detection. AI Studio's UI has advantages: Neon and Carbon by URL, explicit thinking-level and tool toggles, and prompts saved with stable URLs.
3. **App building:** AI Studio Build looks like the strongest free app builder, with Workspace connectors and many starters. Assess export after the UI pass. Until then, keep app building out of the automation path.
4. **Integration plan:**
   - Add model presets to the `gemini` provider: `gemini:gemini-4-hydrogen`, `gemini:gemini-3.7-flash`, `gemini:gemini-3.5-flash-lite`, `gemini:gemini-3.8-flash-tts`.
   - Route chat, replies and judging there first. Use Relay `gemini-web` (Neon) as the fallback for "best" and images.
   - Add per-model RPD counters that mirror the free limits (20, 20, 500) so the router steps down before a 429.
   - Optional: link the env key's project into AI Studio (owner action) so its limits show on `/rate-limit`.

## Next pass (needs the owner to allow aistudio.google.com in the Comma panel, "This site")

- UI runs on Neon, Carbon, Hydrogen and Flash-Lite: answer time, streaming DOM, the done signal, multi-turn, and reopening a prompt URL.
- The Get code dialog.
- A Build project (an animated pricing card in React): files, preview, export, and follow-up edits.
- UI image generation and its limits; whether Veo appears.
- Advanced settings (temperature, top-p, output length).
- No prompts or apps were created in this pass, so there is nothing to clean up.
