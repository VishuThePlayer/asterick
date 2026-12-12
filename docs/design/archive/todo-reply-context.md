# To do: reply context the model cannot see

Reported by the user on 2026-12-12 from Fresh posts. Build after batch 2 (phone view, cleanup, rename).

1. **Images.** A post of only "👀👀" plus a picture got invented replies ("the eyes emoji combo is technically called the 'stare of death'"). The model never saw the picture.
   - Capture image URLs in Comma's X reader (`comma/lib/x-html.ts`, pbs.twimg.com media).
   - Describe the image, including any text in it, with a vision model: Gemini free tier first (key in the user env var `GEMINI_API_KEY`, set 2026-12-12; never stored by Asterick), Groq as fallback. Verified 2026-12-12: `gemini-3.5-flash-lite` read a 960x540 PNG and quoted its text exactly in 3.6 s via `v1beta/models/{model}:generateContent` with `inline_data`; `gemini-2.5-flash` returns 404 for new users. Processes started before the variable was set do not see it: launch Asterick from a fresh shell or pass the variable explicitly.
   - Pass the description to the reply and quote writers.
2. **Quoted posts.** "baited half of the majority 😂" quotes the author's own earlier post; the replies invented a basketball story. The reader already has `quoted_id`.
   - Read the quoted post (text and image) as part of the context.
3. **Guard.** If an image or a quoted post cannot be read or described, the card says so ("has an image I can't see" / "quotes a post I couldn't read"). Suggestions must then avoid specific claims about it: a reaction or a question only. Add a check that drops a reply asserting facts not in the post, its quote or its image description.
