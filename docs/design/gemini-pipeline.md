# Gemini web in the post pipeline (design, 2026-12-12)

A design only. Nothing here is built. It says where the user's Gemini Pro (his own browser, driven by
Comma, served by Relay) makes Asterick's X posts better, what it costs in calls, and what happens when
it is not there.

Read for this: `comma/lib/gemini-web.ts`, `gemini-web-rules.ts`, `gemini-page.ts`,
`jobs/apps/api/src/gemini-web.ts`, `C:\coding\relay\src\gemini.rs`, `gemini_api.rs`, `relay.toml`,
`crates/core/src/engine/pipeline/project.rs`, `crates/core/src/shiplog/capture.rs`, the editor rules and
`docs/design/posting-like-ramxcodes.md`.

## The short version

| Use | Verdict | Web calls a day |
| --- | --- | --- |
| Deep second opinion on the editor's pick (Neon, high thinking) | Worth it. The best use. | 2 to 3 |
| Picture polishing of a real screenshot | Worth it, but Gemini only says *where*; local code changes the pixels | 1 to 2 |
| Explainer diagram, only when the plan asks | Sometimes. Behind a switch, off at first | 0 to 1 |
| Research before a news post | Small gain. Last in line | 0 to 2 |
| Research before a project post | Not worth it: the facts are his own repo | 0 |
| Reading X threads | Not worth it: Gemini cannot read X; Comma's `x-search` already does | 0 |
| Replies | Never. Too many, and Flash-Lite already does them | 0 |

Typical day: 6 calls. Asterick's own ceiling: 12 a day and 6 an hour, against the tool's 40 and 20.

## What exists today (and three gaps found while reading)

- Comma: `geminiWeb` in `comma/lib/gemini-web.ts` takes `prompt, model, images, mode, keep_chat, user,
  pool`. It picks a model by picker name (`chooseModel`), attaches files, types, sends, reads text and
  pictures. 2 tabs, 2 waiting, 3 s between starts, back-off 1/2/4/8 minutes, CAPTCHA pause kept in
  storage. There is no thinking-level argument and no image option.
- Bridge: `jobs/apps/api/src/gemini-web.ts` counts 20 an hour and 40 a day and refunds a call that never
  reached Gemini. `GET /v1/comma/gemini-status` says whether it is paused, without touching Gemini.
- Relay: `gemini.rs` serves `/v1/chat/completions` (`gemini-web[:name]`), `/v1/images/generations` and
  `/v1/images/edits`. On a failed text call `stand_in` answers from the Gemini API
  (`gemini-3.1-flash-lite`) and labels the `model` field. Pictures answer 503 while paused.
- Asterick: `HopSpec` in `crates/core/src/providers/config.rs` already accepts `relay:<target>`, so
  `relay:gemini-web:Neon` parses today. `RelayClient::send` sends no thinking level.

Gaps to fix in the first Relay step:

1. **The 40 a day is per client, twice.** `RequestCaps.take(client)` in the bridge counts each client
   on its own, and Relay keeps its own 40 in `gemini_ask`. With `asterick` and `relay` both allowed, the
   real total can reach 80. Fix: one shared count in the bridge, and Asterick only ever goes through
   Relay.
2. **Relay does not refund.** `gemini_ask` adds to `gemini_calls` before the bridge call and never takes
   it back. During a CAPTCHA pause every attempt eats the day's count though Gemini was never asked.
   Fix: refund on `captcha`, `captcha_paused`, `backoff` and `busy`.
3. **The picked model may stick.** A request with no model name skips `chooseModel`, so it runs on
   whatever the tab's last request picked. To confirm live; if true, a request with no name should pick
   the configured default.

## 1. Relay controls

### Thinking level

Request (either field; `thinking` wins when both are sent):

```json
{ "model": "gemini-web:Neon", "reasoning_effort": "high", "messages": [...] }
{ "model": "gemini-web:Neon", "thinking": "high" }
```

| Sent | Gemini level asked for |
| --- | --- |
| `none`, `minimal`, `low` | low |
| `medium` | medium |
| `high`, `xhigh` | high |
| nothing | `default_thinking` from `relay.toml [gemini]` (new key, default `"medium"`) |

The names on the right are ours. Comma maps them to whatever labels the page shows (see "to confirm").

Changes:

- `relay/src/gemini.rs`: new `fn thinking_of(body: &Value) -> Result<Option<Thinking>, Failure>` (a bad
  value is `bad_args`). `gemini_ask` takes one `Ask { model, mode, prompt, images, thinking, aspect }`
  in place of four arguments, and puts `thinking` in the bridge args. The usage key becomes
  `gemini-web:Neon@high` so `/usage` shows what deep calls cost in time.
- The answer gains one extra field, `"gemini": { "model": "Neon", "thinking": "high", "thinking_set": true }`,
  from what Comma reports. A caller that needs high thinking can see when it did not get it.
- New request field `"fallback": false`: Relay's `stand_in` is skipped for this request and the web
  failure is returned as it is. Asterick uses it, because its own router decides the next step and must
  know who really answered.
- `relay/src/gemini_api.rs`: no thinking setting on the fallback. Flash-Lite is the light stand-in; it
  stays simple.
- Time: Comma waits 170 s for text (`watchAnswer`), the bridge 240 s (`GEMINI_TIMEOUT_MS`), Relay 250 s
  (`timeout_seconds`). High thinking on Neon may need longer. If the live look shows it, raise all three
  together for `thinking = high` only: 300 / 360 / 370 s.

How Comma sets it in the page:

- `gemini-web-rules.ts`: `parseGeminiArgs` reads `thinking` (`'' | 'low' | 'medium' | 'high'`); new pure
  `matchThinking(labels, wanted)` beside `matchModel`.
- `gemini-page.ts`: new targets in `target()`: `thinking` (the control) and `thinking-option` (one
  level by label), and new ops `thinking-current` and `thinking-names`, built like `picker-current` and
  `picker-names`.
- `gemini-web.ts`: new `chooseThinking(tabId, wanted, log)` called in `runRequest` right after
  `chooseModel` and before `attachFiles`. It reads the current level first and clicks only when it
  differs (fewer clicks), using the existing `press()` (script first, real click second). It logs
  `thinking:script`, `thinking:cdp`, `thinking:same` or `thinking:absent` in `paths`.
- When the control is missing, locked, or has no such level: the request still runs, and the result
  says `thinking_set: false`. It never fails for this. A level is a wish, not a gate.

### Image options

| OpenAI field | Meaning here |
| --- | --- |
| `size` (`1024x1024`, `1536x1024`, `1024x1536`, `auto`) | turned into an aspect ratio: 1:1, 3:2, 2:3, none |
| `aspect_ratio` (extra: `16:9`, `1:1`, `4:5`, `3:2`, `2:3`) | wins over `size`. Asterick sends `16:9` for X |
| `n` | kept, max 4, but each picture is one counted request. Asterick always sends 1 |
| `response_format` | as now (`b64_json` or `url`) |
| `thinking` / `reasoning_effort` | same as chat |
| `quality`, `style`, `background` | accepted and ignored, so OpenAI clients do not break |

- `relay/src/gemini.rs`: `ImageJob` gains `aspect: Option<String>` and `thinking`; `generations` reads
  them from JSON, `edits` from the form fields.
- Comma: `parseGeminiArgs` reads `aspect_ratio` (only the listed values). The safe way to set it is in
  words: `imagePrompt(prompt, editing, aspect)` adds one line, "Aspect ratio 16:9 (landscape)." If the
  live look finds a real ratio control in the page, a `chooseAspect` step can replace the line later.
- Comma reports each picture's real width and height in the result (`geminiFetchImages` already holds
  the bytes). Relay passes them on as `"sizes": [[w, h]]`. Nothing is cropped to force a ratio: the
  caller decides whether a wrong ratio is good enough.

### To confirm with a live look at the page (before any code)

One sitting, by hand, with the tool idle. Save the HTML of each open menu into
`comma/lib/fixtures/` so the tests have real markup.

1. Where the thinking control is: inside the model picker, a chip by the prompt box, or a menu. Its
   exact labels.
2. Whether every model has it. Neon may have fixed deep thinking; Auto may hide it.
3. Whether the level and the model stay set after "New chat" in the same tab (gap 3 above).
4. What Auto, Hydrogen and Neon each are (fast, balanced, deep) and which one the picture tool runs on.
   Whether picking a model changes picture quality at all.
5. Whether the page has an aspect-ratio control for pictures, or only the words in the prompt.
6. Whether the picture read from the page is full size or a preview, and whether a full-size download
   needs another click.
7. How long Neon at the highest level takes on a 2,000-word prompt (for the three timeouts).
8. Whether a picture edit of a screenshot keeps small text and digits unchanged. Expected answer: not
   reliably. This decides section 2a.

## 2. Where Gemini earns its place

### 2a. Picture polishing: worth it, with Gemini as the eye and local code as the hand

The risk: a picture model does not edit a screenshot, it redraws it. A redrawn "1,155" can come back as
"1,165", and a redrawn panel is a UI that never existed. That is fake proof. So the rule is:

**No generated pixel ever goes into a picture that is shown as proof.**

How it works:

1. One *text* call with the real screenshot attached (`/v1/chat/completions`, an `image_url` part).
   The prompt gives the post's text and its number and asks for JSON only: `crop` (the box that keeps
   the number and its label and drops the empty chrome), `highlight` (the box around the number),
   `reads` (the text it sees inside the highlight box), and `too_small` (true when the number would be
   unreadable on a phone). Boxes are 0 to 1000 on each axis.
2. Local code does the work, in a new file `crates/core/src/shiplog/polish.rs`:
   `pub fn polish(original: &Path, boxes: &Boxes, out: &Path) -> Result<PathBuf, PolishError>`.
   It may only crop, scale up by a whole factor, pad to 16:9 with the picture's own background colour,
   and draw a plain outline around the highlight box. This needs the `image` crate in
   `crates/core/Cargo.toml` (a new dependency; the only one this design adds).
3. Checks in code before the polished file is used, each one a test:
   - both boxes lie inside the picture, and the highlight lies inside the crop;
   - the crop keeps at least a quarter of the picture and is at least 600 px wide after scaling;
   - `reads` contains the number the post states (`shiplog::shots::numbers_in` on the post's text). If
     not, no outline is drawn. If the number is not in the picture at all, the picture proves nothing
     and the existing rule applies: the version is out.
4. If the call fails or a check fails, the original screenshot is used as it is. A plain screenshot is
   honest; a wrong crop is not worth a post.

How "never fabricate" is enforced, not just promised:

- **By type.** `MediaFile.kind` values `screenshot`, `proof` and files from his clone are *real*. A
  new kind `diagram` is *drawn*. `polish.rs` has no code path that calls a picture endpoint. One
  function, `fn may_be_generated(kind: &str) -> bool`, is the only gate in front of
  `/v1/images/generations`, and it is true for `diagram` only. `/v1/images/edits` is not called by
  Asterick at all. A test asserts both.
- **By record.** `PictureCall` in the store gains `original` (the untouched file) and `steps` (for
  example "crop 120,80,900,620; x2; outline"). The versions tab shows original and polished side by
  side, so he can see nothing was added.
- **By the editor.** `pictures_said` in `project.rs` already tells the editor what each picture is. It
  will say "screenshot, cropped" or "diagram, drawn". One new line in
  `crates/core/prompts/editor_rules.md`: "A drawn diagram is never proof of a number. A candidate whose
  number rests on a drawn picture fails."
- **By privacy.** A screenshot is checked with `shiplog::shots::unsafe_text` and the never-mention
  list before it is sent to Gemini, the same as before it is posted.

Only the editor's pick is polished, not every version: one call a post. This call may use the cheaper
`vision` route as its fallback, since it needs eyes, not depth.

Making small text readable by a picture model ("enhance") is **not worth it** and is left out: it is
the same redraw risk, and a whole-factor scale-up of a tight crop does the job.

### 2b. Explainer diagrams: sometimes, behind a switch

Only when all three hold: the plan's angle has `needs_picture: true`; the plan says the picture is an
explanation and not a result (new plan field `picture_kind: "proof" | "diagram"` in
`crates/core/prompts/project_plan.md` and `engine/project.rs`); and no real file exists (`Pictures::find`
came back empty for a `proof` kind means the version fails as today, never a diagram in its place).

- Call: `/v1/images/generations`, `aspect_ratio: "16:9"`, `n: 1`. The prompt is built in a new
  `crates/core/src/shiplog/diagram.rs` from a new prompt file `crates/core/prompts/diagram.md`: boxes
  and arrows only, at most five labels, the labels given word for word, flat colours, no app window, no
  logo, no screenshot look, no number that is not in the facts.
- Check after: a read-back on the free `vision` route (no web call) lists every word and number in the
  picture. Any label not in the allowed list, any misspelt label, or any number not in the facts
  rejects it. One retry, then the version is out.
- Honest limits: picture models still misspell labels, so expect many rejects. A cheaper and exact
  path exists for later: ask for the diagram as a small text spec and draw it with
  `shiplog::shots::capture_text`, which costs one text call and never misspells. If the reject rate in
  the trial is over half, switch to that.
- Off by default: `[gemini_web] diagrams = false` in `asterick.toml`.

### 2c. The deep second opinion: worth it, the main use

Today the writer, the marker and the strict editor of a project story all run on the `shiplog` route
(Claude through Relay). A judge from another family that reads slowly is the cheapest real gain.

- When: in `settle()` in `crates/core/src/engine/pipeline/project.rs`, after `edited_pick` and before
  `keep`. So it reads the final text, once, for the pick only. Not for versions the editor turned down.
- What it gets: the FACTS, the final text, what the picture is, and the picture itself as an
  `image_url` part when there is one. It is not told what the editor said, so it cannot simply agree.
- What it answers (JSON only; the web chat has no JSON mode, so the parser must accept a fenced
  block): `verdict` (pass or fail), `score` (0 to 10), `unbacked` (claims not in the facts), `generic`
  (could it be written without doing the work), `proof` (does the picture show the number), `slop`
  (phrases that read as AI), `why` (one line for the owner).
- Bar: pass, score 8.5 or more, `unbacked` empty, `generic` false, and `proof` true when there is a
  picture. A fail marks the version `Failed` with "second opinion: <why>", and `write()` goes to the
  next round with that line in `feedback_from`, exactly as a failed final check does today.
- Code: new `crates/core/src/engine/second.rs` (`pub async fn opinion(...) -> Result<Opinion, Light>`)
  and `crates/core/prompts/second_opinion.md`. It reads `editor_rules.md` the same way `editor.rs` does.
- Independence: the router already refuses to let a checker be the model that wrote the text. The new
  `second` route has no Claude step at all.

### 2d. Research: a small gain, last in line

- News and reaction posts (`pipeline.rs`, the `post` route): one call before writing the day's top
  story, asking Gemini (which can search Google) for the primary source, the exact numbers with where
  each comes from, and what is disputed. The answer is added to the writer's material as "CONTEXT, not
  FACTS": the writer may not state a number that is only in CONTEXT unless it carries a link the
  existing `verify` step can open. Worth trying, at most 2 a day, only when budget is left over.
- Project posts: not worth it. The facts are in his repo and the rule is "nothing invented".
- Threads on X: not worth it. Gemini cannot read X behind the login; Comma's `x-search` and `x-post`
  read the real thread and cost no Gemini call.

## 3. Routing and budget

New steps in `asterick.toml [routing]`. A thinking level is written after `@`; `HopSpec::from_str` in
`crates/core/src/providers/config.rs` gains an `effort` field and `RelayClient::send` sends it as
`reasoning_effort`, with `"fallback": false`.

| Step (route name) | First choice | Thinking | Fallback | Expected a day | Cap a day |
| --- | --- | --- | --- | --- | --- |
| Second opinion (`second`) | `relay:gemini-web:Neon@high` | high | `gemini:gemini-3.5-flash` (API), marked "light" | 2 to 3 | 4 |
| Picture boxes (`polish`) | `relay:gemini-web@medium` (Auto) | medium | the `vision` route (API) | 1 to 2 | 2 |
| Diagram (`diagram`) | `/v1/images/generations`, `gemini-web` | default | none: the version is out | 0 to 1 | 2 (one retry) |
| Diagram read-back | the `vision` route (API) | n/a | n/a | 0 web calls | n/a |
| Research (`research`) | `relay:gemini-web@medium` (Auto) | medium | none: write without it | 0 to 2 | 2 |
| Replies, quotes, marking, writing | unchanged, never the web tool | n/a | n/a | 0 | 0 |

- Typical day 6, worst day 10. Asterick's own ceiling is **12 a day and 6 an hour**, kept in
  `asterick.toml`:

  ```toml
  [gemini_web]
  per_day = 12
  per_hour = 6
  reserve = 5        # research may spend only while more than this many are left
  diagrams = false
  ```

  That leaves 28 of the 40 for his own use of the tool and for testing.
- The count lives in Asterick (`crates/core/src/providers/day.rs`, which already counts requests a day
  per model), so Asterick stops before Relay has to say no. A call the bridge refunded is not counted.
- Calls go one at a time from Asterick (never two of its own in flight), so it uses one of the two
  tabs and at most one waiting place. The other tab stays free for him.
- The Relay timeout for a `gemini-web` target must be longer than the 60 to 180 s used for Claude: 330 s,
  set per target in `RelayConfig`.

Priority when the budget is tight (highest first):

1. Picture work for a picked post whose picture is needed. It is the only thing that can block a post.
2. The second opinion on a picked project post.
3. A diagram.
4. Research. Only while more than `reserve` calls are left today.
5. Replies never ask. Posts beat replies by replies not being in the queue at all.

Build-in-public posts are at most 2 a day, so lines 1 and 2 need 4 to 6 calls on the busiest day. The
reserve of 5 guarantees them.

## 4. When it fails

Before every web call Asterick reads `GET /v1/comma/gemini-status` (no Gemini request is made) and its
own count. If paused or out of budget, it goes straight to the fallback and spends nothing.

| Case | How it shows | Second opinion | Picture boxes | Diagram | Research |
| --- | --- | --- | --- | --- | --- |
| CAPTCHA pause (`captcha`, `captcha_paused`, 503) | status says paused; Comma has already told him | light judge (Flash API) now; ask Neon once more when the pause ends, if the post has not gone out | `vision` route | version is out; other versions go on | skipped |
| Busy (`busy`, `backoff`, 503) | 2 running and 2 waiting, or a path backing off | wait and try once more after 60 s, then the light judge | `vision` route at once | one more try after 60 s, then out | skipped |
| Quota (`quota` from Google; `hourly_cap`, `daily_cap`, 429) | Google's or our own limit | light judge. For `hourly_cap`, ask Neon again next hour if the post has not gone out | `vision` route | out | skipped |
| Model missing (`model_not_found`, 404) | Neon renamed or locked | try plain `gemini-web` (Auto) at high, mark "not Neon"; tell him once on the Automation page | same without a name | same | same |
| Refused (`refused`, 422) | Gemini declined | treated as no opinion, light judge | original screenshot | out | skipped |
| Timeout (504) | no answer in time | light judge; no second try (a second deep call is a second cost) | original screenshot | out | skipped |
| Relay not running | connection refused at once | light judge | `vision` route | out | skipped |

Rules behind the table:

- **Degrade, do not block.** A post never waits on Gemini, with one exception: a version that needs a
  diagram and cannot get one is out, the same way a version that needs a screenshot and has none is out
  today (`picture_step`). The story's other versions go on, so the day can still have a text post.
- **A light opinion is said, not hidden.** The draft stores `second: light (Gemini web paused)` and
  the versions tab shows it. A light judge can still fail a post. A light pass does not count as a deep
  pass in any later measurement of the judge.
- **Never work around a CAPTCHA.** Nothing reloads, retries, opens a new tab, switches account or
  solves it. The pause ends only when he ticks the box and Comma's `geminiCaptchaTick` sees the prompt
  box again. While paused Asterick makes no web call at all.
- **After a pause, go slowly.** For the first hour after a pause ends Asterick allows itself 2 web
  calls, not 6, and no diagram. A pause is a sign the pace was too high.
- **A normal day can have no Gemini.** "Second opinion: light" and "no diagram" are states on the
  Automation page, not errors.

## 5. Tests and rollout

Each step is small, ends with tests passing, and can stop there.

**Can start now (Relay and Comma only, no Asterick core code):**

0. **Live look.** The eight questions in section 1. Save fixtures. No code.
1. **Count fixes.** One shared cap in the bridge (`RequestCaps`), refund in Relay's `gemini_ask`.
   Tests: `jobs/apps/api` cap test with two clients sharing 40; `relay/src/tests.rs` test that a
   `captcha_paused` reply leaves `gemini_calls` unchanged.
2. **Thinking in Comma.** `parseGeminiArgs`, `matchThinking`, the page ops, `chooseThinking`. Tests in
   `comma/lib/gemini-web.test.ts` against the saved fixture: level picked, level already set (no
   click), control absent (request runs, `thinking_set: false`), unknown value (`bad_args`).
3. **Thinking in Relay.** `thinking_of`, `Ask`, the `gemini` answer field, `"fallback": false`. Tests in
   `gemini.rs`: the mapping table, `thinking` beats `reasoning_effort`, a bad value is 400, the bridge
   args carry the level, fallback off returns the web failure.
4. **Image options.** `aspect_ratio` and `size` in Relay and Comma, sizes in the reply. Tests:
   `imagePrompt` adds the ratio line once; `size` maps to a ratio; unknown ratio is 400.
5. **One real check by hand**, three calls in all: Neon at high through Relay, one 16:9 picture, one
   text call with a picture attached. Not a loop, not a script that repeats.

**Asterick, not yet the pipeline:**

6. **Route and budget.** `HopSpec` reads `@high`; `RelayClient::send` sends it; per-target timeout; the
   `[gemini_web]` ceiling in `providers/day.rs`; the status read. Tests with the fake Relay already in
   `providers/router.rs` tests: the effort is in the body, the 13th call of a day is refused locally, a
   paused status means no request leaves.
7. **`polish.rs`** on its own: boxes in, file out. Tests on a fixture screenshot: crop and scale are
   exact, a highlight outside the crop is refused, a wrong `reads` draws no outline,
   `may_be_generated("screenshot")` is false.

**Touches `engine/pipeline/project.rs`:**

8. **Second opinion in shadow.** `second.rs`, the prompt, the call in `settle()`. It stores its verdict
   and changes nothing. Tests in `project.rs` with the `Script` model stand-in already there: the
   opinion is asked once per pick, never for a turned-down round, and a failing Relay stores "light".
   Run it for ten real posts and compare with what he approved and rejected.
9. **Second opinion enforced.** A fail sends the story to the next round. Test: a failed opinion marks
   the version `Failed` and its reason reaches `feedback_from`.
10. **Polish the pick.** `settle()` polishes the pick's picture before `keep`; `PictureCall` stores the
    original and the steps; `pictures_said` names the kind. Test: with the boxes call failing, the
    original file is attached.
11. **Diagrams**, with the switch off by default: `picture_kind` in the plan, `diagram.rs`, the last
    branch of `Pictures::find`, the editor rule. Tests: a `proof` kind never reaches the picture
    endpoint; a diagram with an unknown label is rejected; the retry happens once.

**Touches `engine/pipeline.rs` (news posts), last:**

12. **Research** for the top story, under the reserve. Test: with 5 or fewer calls left no research
    call is made; a number only in CONTEXT without a link fails `verify`.

No test ever opens Gemini. Comma tests use saved HTML, Relay tests use its fake bridge, Asterick tests
use the fake Relay and the `Capture` stand-in. The only live calls are step 0 (by hand) and step 5
(three calls).
