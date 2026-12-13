# Model bake-off: who writes his X posts and replies best

Run 13 Dec 2026 by an Opus agent. Nothing was posted. Port 8790 was not called, and no code or config was changed. The work files (prompts, raw answers, scores, scripts) are in `data/test-night/bakeoff/`, which git ignores.

## Setup
- **Prompts, as the pipeline sends them.** B1-B3 are the exact writer requests from the lab log, `bip-lab/relay-calls.jsonl` lines 66 (R5, the 1,155-token story, `normal`), 36 (R6 Portfolio, `first_post`) and 10 (R0 account intro). The full `project_writer.md` system text is there, with FACTS, PLAN and ANGLES filled in.
- **Reply prompt.** R1-R3 use `reply.md` filled the way `reply.rs` fills it: 16 of his real X replies word for word, the live voice profile, the `reply-on-big-accounts` playbook, `user_prompt` format, and `IMAGE in the post, described:` and `QUOTED POST by @` lines from `image_notes`. Three things differ from the pipeline: the openers are "(none)", there is no web context and no learned block, and the short card is replaced by a length line. All models got the identical prompt.
- **One call per model per item.** From each answer the panel judged one text: for build-in-public, the version the model's own `reasoning` said it would post (otherwise the first); for replies, the first option. The 41 texts were shuffled under ids T01-T41 (seed 13) and scored blind before unblinding.
- **Sonnet's B1-B3 are the lab's own Sonnet answers** to those exact requests (0 new calls). The prompt and the model are the same, so the test is the same.
- **Panel.** 4 personas, each scoring 1-10 on stop scrolling, understood, sounds like a real person, would follow:
  - P1 an Indian dev who follows build-in-public accounts;
  - P2 a non-technical stranger;
  - P3 a recruiter;
  - P4 the owner, judged against his real lines ("I am only able to use 16k context...", "Anyone in chat can explain what this guy is really tryna build brah", "Bro'ss AI really wanna leave him ASAP atp 💀").
  
  The owner's larp rule applied: playful or non-literal text was not marked down. Only made-up facts and empty hype were. "Panel" in the tables is the mean of all 16 marks.
- **Independent reader.** Gemini web Neon (high thinking) got the whole anonymised set once, with the same rubric, personas, larp rule and post context. "Gemini" is its mean of 16.

## Cost (calls used)
| Provider | Calls | Notes |
|---|---|---|
| Relay, Claude | 12 (opus 6, sonnet 3, haiku 3) | counter 44 to 56 of 60; Sonnet B1-B3 reused from the lab |
| Gemini web (through Relay `gemini-web:<name>`, x-caller bakeoff) | 13 (Neon 6 + judge 1, Hydrogen 6) | Comma refuses `client: bakeoff` ("gemini_web is only for Asterick and Relay"); that 1 refused call reached no Gemini. Not paused, no CAPTCHA, 0 fallbacks; status 13/20 this hour |
| Gemini API | 8 | 3.5-flash: 503, connection reset, then 1 ok (389 s), then 4 x 429 daily quota spent. 3.1-flash-lite: 1 ok |
| Groq gpt-oss-120b | 12 (6 ok) | the first 6 got 403 Cloudflare 1010 for urllib's user agent; reran with a generic UA |
| OpenRouter Nemotron 3 Ultra free | 6 | |
| GLM (local, 8080) | 0 | **not running**: no answer on 8080, so it was not tested |

Haiku wrote replies only, and the Gemini API has 1 text per model (quota). Those columns are thin: read them as hints.

## Per item (sorted by panel)

### B1 Asterick, 1,155-token story (normal, later post)
| Model | Text (the version it would post / first option) | Dev | Stranger | Recruiter | Owner | Panel | Gemini |
|---|---|---|---|---|---|---|---|
| GemWeb Neon | gave Asterick, my local AI for posts and job forms, a contents page instead of a full manual /  / it sees a list of how-to notes, at most 12 lines, and opens one only when needed /  / the fixed text it reads in chat before i type sits at 1,155 tokens (small text chunks) | 6.0 | 5.2 | 5.8 | 5.0 | **5.5** | 3.9 |
| GemWeb Hydrogen | Asterick (my local AI app for posts and jobs) works like a contents page now /  / instead of loading all rules upfront, the AI sees a short list of how-to notes and opens one only when needed /  / keeps starting instructions at 1,155 tokens before i type anything | 5.8 | 5.2 | 5.8 | 5.2 | **5.5** | 4.9 |
| Opus | asterick (my local AI app for X posts and job forms) works like a book with a contents page now /  / the AI sees a list of at most 12 lines of how-to notes and opens one only when it needs it /  / fixed text it reads before my words in chat: 1,155 tokens | 5.5 | 4.5 | 5.2 | 4.8 | **5.0** | 3.9 |
| Sonnet | asterick, my local AI app for posts and job forms, now has a contents page for its how-to notes /  / the AI sees at most 12 short lines and opens a full note only when it needs one /  / fixed instructions in chat: 1,155 tokens (small chunks of text) | 5.5 | 4.5 | 5.2 | 4.8 | **5.0** | 3.6 |
| Gemini 3.5 Flash API | Asterick (my local AI app for drafting X posts and filling job forms) now works like a book with a contents page /  / instead of loading all my how-to guides into memory, it keeps a 12-line index and only reads a full skill when needed /  / keeps the fixed prompt to 1,155 tokens out of my 2,500 test limit | 5.5 | 4.5 | 5.2 | 4.5 | **4.9** | 5.4 |
| Nemotron Ultra | asterick (my local ai app for posts) now works like a contents page: the ai sees a short list of skills and opens the full note only when it needs it. fixed prompt is 1,155 tokens in chat, under a 2,500 test limit | 4.5 | 3.8 | 4.5 | 3.8 | **4.1** | 4.6 |
| gpt-oss-120b | asterick (my local AI workbench that drafts posts and fills job applications) works like a tiny contents page – it shows a short list of how‑to notes and only opens the full one when needed. the fixed instructions it reads are 1,155 tokens, so most of the prompt stays free for your actual content | 4.5 | 3.8 | 4.8 | 3.2 | **4.1** | 4.0 |

### B2 Portfolio greetings (first post about the project)
| Model | Text (the version it would post / first option) | Dev | Stranger | Recruiter | Owner | Panel | Gemini |
|---|---|---|---|---|---|---|---|
| Sonnet | Portfolio, my personal site, now says hello in big words next to a status dot /  / short ones like 你好 and Hola sat left of centre, so each word and dot are centred as one now /  / a 5 s CSS backup covers slow loads until JavaScript takes over and cancels it | 6.0 | 5.5 | 5.8 | 5.2 | **5.6** | 3.9 |
| GemWeb Neon | Portfolio (my static Next.js personal site) opens with big greetings led by a status dot /  / 你好 and Hola sat left of centre off a fixed dot until i centred word and dot as one /  / a 5 s CSS backup runs without JavaScript and gets cancelled on load so it can't cut mid-glide | 5.8 | 4.8 | 5.5 | 5.0 | **5.2** | 4.7 |
| Opus | my portfolio site (static Next.js, small Cloudflare Worker API) opens with big greetings led by a status dot /  / 你好 and Hola used to sit left of centre, now each word and its dot centre as one /  / once js loads it kills the 5 s css failsafe so a slow page can't cut it mid-glide | 5.8 | 4.5 | 5.5 | 5.0 | **5.2** | 4.9 |
| GemWeb Hydrogen | Portfolio, my personal site on static Next.js + Cloudflare Worker, opens with big greetings next to a dot /  / short words like 你好 and Hola sat left of centre until i centred each word and dot as one, with a 5 s CSS failsafe if JS loads slow | 5.5 | 4.5 | 5.5 | 5.0 | **5.1** | 4.4 |
| Nemotron Ultra | Portfolio (my personal site, a static Next.js app with a small Cloudflare Worker API) opens with big greetings led by a status dot. /  / short words like 你好 and Hola used to sit left of centre, pushing the name off axis. fixed it by centring each word with its dot as one lockup. /  / backup: a 5 s CSS timer that JavaScript cancels once it loads, so a slow connection can't cut the sequence mid-glide | 5.2 | 4.2 | 5.5 | 3.8 | **4.7** | 4.1 |
| gpt-oss-120b | portfolio (my personal site: a static Next.js app with a small Cloudflare Worker API) greets you with big words and a moving dot. short words like 你好, Hola start left of centre, then the dot pulls them to centre as one. js cancels the 5 s CSS failsafe so slow loads don’t cut the glide | 4.2 | 3.8 | 4.2 | 3.5 | **3.9** | 2.8 |

### B3 account intro (all projects)
| Model | Text (the version it would post / first option) | Dev | Stranger | Recruiter | Owner | Panel | Gemini |
|---|---|---|---|---|---|---|---|
| Nemotron Ultra | i'm vitthal, a backend dev building local-first ai tools in public. /  / asterick (a local ai workbench that drafts x posts and fills job applications) handles the two chores i kept doing by hand. /  / also relay (local openai-compatible endpoint for claude), vider (scene description to gif), portfolio (static next.js with a cloudflare worker api). /  / asterick's setup now explains when x blocks search. /  / follow along if you build this stuff | 5.8 | 4.8 | 5.8 | 5.8 | **5.5** | 5.6 |
| GemWeb Hydrogen | i'm Vitthal, backend dev building local-first AI tools. /  / Asterick (local AI workbench) drafts X posts and fills job apps. Setup now explains when X blocks search. / plus: Relay (local Claude API), Vider (scene to GIF), Portfolio (Next.js + Cloudflare Worker) /  / more updates soon | 4.8 | 3.8 | 5.8 | 5.2 | **4.9** | 4.8 |
| gpt-oss-120b | vitthal, backend dev building local‑first ai tools /  / asterick (local ai workbench that drafts x posts and fills job applications) now explains when x blocks search /  / portfolio (static next.js site + cloudflare worker api) /  / vider (scene description → gif) /  / relay (local openai‑compatible endpoint for claude) /  / anyone else run into x blocking search | 4.8 | 3.2 | 4.8 | 4.5 | **4.3** | 4.0 |
| Sonnet | i'm Vitthal, backend dev, local-first AI tools in public: /  / Asterick: AI workbench, X posts + job applications / Relay: OpenAI-compatible endpoint to Claude / Vider: scene description to gif / Portfolio: static Next.js + Worker API /  / latest: Asterick's setup explains X search blocks | 4.0 | 2.8 | 4.8 | 3.2 | **3.7** | 5.3 |
| Opus | i'm Vitthal, backend dev building local-first AI tools /  / Asterick: workbench for X posts and job apps / Relay: local OpenAI-compatible endpoint for Claude / Vider: scene description in, gif out / Portfolio: Next.js + a Cloudflare Worker /  / Asterick setup now says when X blocks search | 4.0 | 2.8 | 4.8 | 3.2 | **3.7** | 5.7 |
| GemWeb Neon | i'm Vitthal, backend dev building local-first AI tools in public / Asterick (local AI workbench) drafts X posts, fills job apps / Relay (Claude OpenAI endpoint), Vider (scene to GIF), Portfolio (Next.js + Cloudflare Worker) / Asterick Setup explains when X blocks search. more soon | 3.8 | 2.5 | 4.8 | 3.5 | **3.6** | 4.2 |

### R1 AI/dev: @chasers24k "316 tok/s from a 35B model on a Mac" (quote post)
| Model | Text (the version it would post / first option) | Dev | Stranger | Recruiter | Owner | Panel | Gemini |
|---|---|---|---|---|---|---|---|
| GemWeb Neon | Nobody can read at 536 tok/s for coding lol | 7.0 | 5.2 | 5.5 | 7.0 | **6.2** | 6.2 |
| Opus | What does the Metal 3 fallback hit on M4 Max? Most of us don't have an M5 yet | 7.2 | 4.2 | 6.2 | 6.5 | **6.1** | 5.9 |
| Sonnet | 316 vs 45.8 sounds wild till you see 4-bit vs Q8 💀 | 6.8 | 4.2 | 5.5 | 7.0 | **5.9** | 5.1 |
| Haiku | Same quant on the llama.cpp side is the number that matters. Did anyone run Q4 there yet? | 6.5 | 3.2 | 6.0 | 5.0 | **5.2** | 5.7 |
| Nemotron Ultra | 7x gap is wild but 4-bit vs Q8 ain't fair fight | 6.0 | 4.0 | 4.5 | 6.2 | **5.2** | 4.0 |
| Gemini 3.1 Flash-Lite API | 316 tok/s on a 35B model is actually absurd numbers | 4.5 | 3.2 | 3.8 | 5.2 | **4.2** | 3.9 |
| gpt-oss-120b | 316 tok/s on Metal 4 wild | 4.5 | 3.2 | 3.8 | 5.0 | **4.1** | 3.9 |
| GemWeb Hydrogen | Bro turned an M5 Max into a cloud API with Metal 4 | 4.2 | 3.5 | 3.0 | 4.5 | **3.8** | 5.9 |

### R2 news: @Kalshi "Diamond prices have fallen to their lowest this century"
| Model | Text (the version it would post / first option) | Dev | Stranger | Recruiter | Owner | Panel | Gemini |
|---|---|---|---|---|---|---|---|
| Sonnet | Lab grown ones really humbled the “forever” stone 💀 | 6.8 | 6.0 | 5.5 | 7.0 | **6.3** | 6.6 |
| Opus | Diamonds are forever but the price clearly isn't lol | 6.2 | 6.5 | 5.8 | 6.2 | **6.2** | 6.1 |
| Haiku | Good for the ring budget, probably bad for the miners | 6.2 | 6.2 | 6.2 | 5.8 | **6.1** | 4.9 |
| GemWeb Neon | Guess diamonds are finally on sale lol | 6.2 | 6.2 | 5.0 | 6.5 | **6.0** | 5.1 |
| GemWeb Hydrogen | Guess diamonds are not forever after all lol | 5.8 | 6.0 | 5.0 | 6.2 | **5.8** | 5.1 |
| Nemotron Ultra | Lab grown eating natural's lunch | 5.8 | 5.2 | 5.0 | 5.2 | **5.3** | 5.6 |
| gpt-oss-120b | Wadu heck | 3.5 | 2.5 | 2.0 | 4.0 | **3.0** | 2.9 |

### R3 image: @gmoult "heat my house the habsburg way" + 3 stove photo descriptions
| Model | Text (the version it would post / first option) | Dev | Stranger | Recruiter | Owner | Panel | Gemini |
|---|---|---|---|---|---|---|---|
| Opus | That green tiled one looks like it belongs in a palace lol | 6.2 | 6.5 | 5.8 | 6.2 | **6.2** | 5.4 |
| Nemotron Ultra | That green Hagwerk is a whole flex | 6.2 | 5.5 | 5.2 | 6.8 | **5.9** | 6.1 |
| Sonnet | Green tiles with the fire in the middle is so clean | 6.0 | 5.8 | 5.8 | 5.8 | **5.8** | 5.9 |
| GemWeb Neon | Wadu heck is that giant green tiled stove | 5.8 | 5.5 | 4.8 | 6.2 | **5.6** | 4.6 |
| GemWeb Hydrogen | Wadu heck is that giant green tiled stove | 5.8 | 5.5 | 4.8 | 6.2 | **5.6** | 4.6 |
| Haiku | Habsburg heating with a 14.3 mila wood bill sounds about right lol | 5.0 | 4.2 | 4.0 | 5.0 | **4.6** | 5.4 |
| gpt-oss-120b | HAGWERK vibes | 3.2 | 2.5 | 2.5 | 3.5 | **2.9** | 2.8 |

## Averages per model
Panel = my 4 personas (mean of 16 marks); Gemini = the independent reader. n = texts judged (B + R). Speed = median seconds per call (Sonnet B from the lab log).

| Model | Build-in-public panel | BIP Gemini | Replies panel | Replies Gemini | n | Dev | Stranger | Recruiter | Owner | Speed |
|---|---|---|---|---|---|---|---|---|---|---|
| Opus (Relay) | 4.62 | 4.83 | **6.15** | 5.79 | 3+3 | 5.8 | 4.8 | 5.5 | 5.3 | 12 s |
| Sonnet (Relay) | 4.77 | 4.29 | 6.00 | **5.85** | 3+3 | 5.8 | 4.8 | 5.4 | 5.5 | 8 s |
| Haiku (Relay) | - | - | 5.29 | 5.33 | 0+3 | 5.9 | 4.6 | 5.4 | 5.2 | 4 s |
| Gemini web Neon (high) | 4.79 | 4.27 | 5.92 | 5.31 | 3+3 | 5.8 | 4.9 | 5.2 | 5.5 | 70 s (52 reply, 88-214 BIP) |
| Gemini web Hydrogen (high) | **5.17** | 4.69 | 5.04 | 5.21 | 3+3 | 5.3 | 4.8 | 5.0 | 5.4 | 32 s |
| Nemotron 3 Ultra (OpenRouter free) | 4.77 | 4.77 | 5.48 | 5.23 | 3+3 | 5.6 | 4.6 | 5.1 | 5.2 | 23 s |
| gpt-oss-120b (Groq) | 4.10 | 3.60 | 3.35 | 3.21 | 3+3 | 4.1 | 3.2 | 3.7 | 4.0 | 2 s |
| Gemini 3.5 Flash (API) | 4.94 | **5.38** | - | - | 1+0 | | | | | 389 s (overloaded) |
| Gemini 3.1 Flash-Lite (API) | - | - | 4.19 | 3.88 | 0+1 | | | | | 4 s |

By criterion, over all texts: "understood" is highest (6-7) and "would follow" lowest (about 4) for every model except gpt-oss (4.7 / 2.7).

## Best and worst text per model (panel score)
- **Opus**: best (R2, 6.2) "Diamonds are forever but the price clearly isn't lol"; worst (B3, 3.7) "i'm Vitthal, backend dev building local-first AI tools /  / Asterick: workbench for X posts and job apps / Relay: local OpenAI-compatible endpoint for Claude / Vider: scene description in, gif out / Portfolio: Next.js + a Cloudflare Worker /  / Asterick setup now says when X blocks search"
- **Sonnet**: best (R2, 6.3) "Lab grown ones really humbled the “forever” stone 💀"; worst (B3, 3.7) "i'm Vitthal, backend dev, local-first AI tools in public: /  / Asterick: AI workbench, X posts + job applications / Relay: OpenAI-compatible endpoint to Claude / Vider: scene description to gif / Portfolio: static Next.js + Worker API /  / latest: Asterick's setup explains X search blocks"
- **Haiku**: best (R2, 6.1) "Good for the ring budget, probably bad for the miners"; worst (R3, 4.6) "Habsburg heating with a 14.3 mila wood bill sounds about right lol"
- **GemWeb Neon**: best (R1, 6.2) "Nobody can read at 536 tok/s for coding lol"; worst (B3, 3.6) "i'm Vitthal, backend dev building local-first AI tools in public / Asterick (local AI workbench) drafts X posts, fills job apps / Relay (Claude OpenAI endpoint), Vider (scene to GIF), Portfolio (Next.js + Cloudflare Worker) / Asterick Setup explains when X blocks search. more soon"
- **GemWeb Hydrogen**: best (R2, 5.8) "Guess diamonds are not forever after all lol"; worst (R1, 3.8) "Bro turned an M5 Max into a cloud API with Metal 4"
- **Nemotron Ultra**: best (R3, 5.9) "That green Hagwerk is a whole flex"; worst (B1, 4.1) "asterick (my local ai app for posts) now works like a contents page: the ai sees a short list of skills and opens the full note only when it needs it. fixed prompt is 1,155 tokens in chat, under a 2,500 test limit"
- **gpt-oss-120b**: best (B3, 4.3) "vitthal, backend dev building local‑first ai tools /  / asterick (local ai workbench that drafts x posts and fills job applications) now explains when x blocks search /  / portfolio (static next.js site + cloudflare worker api) /  / vider (scene description → gif) /  / relay (local openai‑compatible endpoint for claude) /  / anyone else run into x blocking search"; worst (R3, 2.9) "HAGWERK vibes"
- **Gemini 3.5 Flash API**: best (B1, 4.9) "Asterick (my local AI app for drafting X posts and filling job forms) now works like a book with a contents page /  / instead of loading all my how-to guides into memory, it keeps a 12-line index and only reads a full skill when needed /  / keeps the fixed prompt to 1,155 tokens out of my 2,500 test limit" (only one text)
- **Gemini 3.1 Flash-Lite API**: best (R1, 4.2) "316 tok/s on a 35B model is actually absurd numbers" (only one text)

## What the numbers say
- **Build-in-public: no model fixes it.** The build-in-public scores span 4.1-5.2, and none would pass the results doc's "postable" bar.
  - The plan decides the shape. 6 of 7 B1 texts are the same "contents page" post, because the PLAN gives the metaphor and the gloss.
  - On B3 (account intro), Opus and Sonnet wrote the same label list the results doc already marks as worst (V8).
  - The writer prompt and plan are the bottleneck, not the model. Model choice moves BIP by less than a point.
- **Replies separate the models.** Opus and Sonnet lead on both panels. Gemini web Neon is close on mine (5.92). Nemotron is the best free API model. gpt-oss-120b is clearly worst: catchphrase-only ("Wadu heck", "HAGWERK vibes") or awe-only ("316 tok/s on Metal 4 wild"). The pipeline's code checks or judge should reject those.
- **Made-up facts** (marked down):
  - Hydrogen R1 "turned an M5 Max into a cloud API" (no API in the post);
  - Haiku R3 "a 14.3 mila wood bill" (guesses what the image text means);
  - gpt-oss B2 "the dot pulls them to centre" (invents the animation).
  
  gpt-oss B1 also used an en dash, which the prompt bans.
- **Larp.**
  - Can larp: Sonnet ("Lab grown ones really humbled the forever stone 💀", "316 vs 45.8 sounds wild till you see 4-bit vs Q8 💀"), Gemini web Neon ("Nobody can read at 536 tok/s for coding lol"), Nemotron ("That green Hagwerk is a whole flex"), and Opus more mildly ("Diamonds are forever but the price clearly isn't lol").
  - Hydrogen larps, but invents to do it.
  - Stiff: gpt-oss and Gemini Flash-Lite, which paste a catchphrase or an awe line instead of a joke.
  - Neon and Hydrogen both wrote "Wadu heck is that giant green tiled stove" word for word: the same tic, in two different models.
  - In build-in-public no model larps; the writer prompt ("never a victory lap", house voice) shuts it off.

## Panel vs Gemini
- **Correlation:** 0.57 over 41 texts. The two agree on the order of models for replies: Opus and Sonnet top, gpt-oss bottom, Nemotron and Haiku in the middle.
- **Best per item:** agree on 2 of 6 (R1 T31 Neon, R2 T30 Sonnet). R3 is close: Gemini picked T32 Nemotron, the panel picked T06 Opus by 0.25.
- **Worst per item:** agree on 3 of 6 (B2 T13, R2 T09, R3 T12).
- **Biggest disagreement:** B3. Gemini scored the label-list intros 5.3-5.7 and picked Opus's (T28) as best. The panel scored them 3.7, the results doc's known-worst shape.
- **Missed facts:** Gemini gave Hydrogen's invented "cloud API" reply 5.9. It did catch gpt-oss's distorted animation (2.8).
- **Strictness:** Gemini is less strict on facts and on list templates, and stricter on BIP voice. Its note: "forced lowercase, stiff glosses like (small chunks of text), British centre / 5 s formatting, patch-note endings".

## Recommendation
- **Build-in-public writer:** Gemini web **Hydrogen** (high), with **Sonnet** via Relay as fallback.
  - Hydrogen topped the panel (5.17), is free of the 60-a-day Claude cap that a 5-call story eats, and takes about 30 s.
  - The margin over Sonnet, Neon and Nemotron is within noise. The bigger win is fixing the plan and prompt (one metaphor for every version, the label-list intro), not the model.
  - Do not use gpt-oss for drafting.
- **Replies:** **Sonnet** via Relay when the cap allows (6.00 / 5.85, 4-8 s, larps well). Opus is level (6.15) but costlier.
  - Free path: Gemini web **Neon** when a 50 s wait is fine (20 an hour), otherwise **Nemotron 3 Ultra**.
  - The live `reply` route puts gpt-oss-120b before Nemotron. On this test that order should be swapped or gpt-oss dropped. This is not changed here.
  - Gemini 3.5 Flash, first on the route, could not be tested on replies: the free quota was spent (429), so the route already falls through to the next model most days.
- **Judge:** do not trust Gemini web alone. It missed an invented fact and rewarded the label-list template. Use it as a second reader for tone only.
  - For fact and template judgement, use a Claude model (Sonnet). Its own texts were the cleanest on facts.
  - Claude was not tested as a judge here.
