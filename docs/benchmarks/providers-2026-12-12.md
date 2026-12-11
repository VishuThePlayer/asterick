# Provider comparison, 2026-12-12

Can Gemini replace the local GLM, and how should they be combined? Every provider got the same stored posts and stories, the same prompts and the same token limits. Gemini 3.5 Flash judged everything with the existing reviewer prompt, blind: drafts from all providers for one post or story were shuffled together under numbers, with nothing saying who wrote them. Cost is nil on every row (local, or free tier).

## What was run

- 5 reply tasks on stored posts by watched accounts. The reply prompt, with no web search and no thread read, so no X read and no browser was involved. Each returns the writer's raw options, before the engine's own checks.
- 3 post drafts from the best-ranked stories with a readable article. The writer prompt without the profile or anything the user taught it, because that stays on the local model (see the privacy rule). The local model got the same profile-free prompt.
- 1 learning review over the last 7 decisions on drafts that were posted. Only those, as the text that went out: rejections, edits and reasons never leave the machine, so this is a smaller input than the real review.
- Scores are the reviewer's 0-10 dimensions. *Weighted* is the engine's own formula without its gates; *keep* is the share the engine would keep (gates passed and at least 6.5).
- Latency is the time from sending a request to the end of the answer, summed over a task's calls; waits for a provider's own limit are left out. The local model ran ungated, with a pause between runs. Tokens are what each provider reported, including reasoning.
- The judge's own usage: 8 calls, 13334 tokens in, 8751 out.

## Speed, tokens and reliability

| Provider | Tasks that worked | Reply, median | Draft, median | Learning review | Tokens in / out per task | Cost |
|---|---|---|---|---|---|---|
| GLM-4.7-Flash (local) | 9 of 9 | 2.4 s | 10.6 s | 3.2 s | 1663 / 208 | free |
| Gemini 3.5 Flash | 9 of 9 | 9.7 s | 8.7 s | 2.6 s | 1732 / 259 | free |
| Gemini 3.5 Flash-Lite | 9 of 9 | 1.4 s | 2.4 s | 0.8 s | 1732 / 197 | free |
| Groq gpt-oss-120b | 7 of 9 | 0.9 s | 1.4 s | 1.2 s | 1230 / 203 | free |

- Groq gpt-oss-120b failed draft 7: no provider can take this request: openai/gpt-oss-120b is at its limit
- Groq gpt-oss-120b failed draft 8: no provider can take this request: openai/gpt-oss-120b is at its limit

## Reply suggestions

| Provider | Options | Weighted | Hook | Voice | Specificity | Grounding | Keep |
|---|---|---|---|---|---|---|---|
| GLM-4.7-Flash (local) | 14 | 5.2 | 5.0 | 5.5 | 4.5 | 6.8 | 1 of 11 |
| Gemini 3.5 Flash | 15 | 5.1 | 4.7 | 5.2 | 4.5 | 9.1 | 3 of 12 |
| Gemini 3.5 Flash-Lite | 15 | 5.9 | 5.9 | 7.1 | 4.3 | 8.8 | 4 of 12 |
| Groq gpt-oss-120b | 15 | 4.2 | 3.9 | 3.2 | 4.6 | 6.9 | 0 of 12 |

## Post drafts

| Provider | Options | Weighted | Hook | Voice | Specificity | Grounding | Keep |
|---|---|---|---|---|---|---|---|
| GLM-4.7-Flash (local) | 12 | 4.4 | 4.5 | 5.1 | 4.3 | 7.6 | 2 of 12 |
| Gemini 3.5 Flash | 12 | 6.0 | 5.8 | 5.8 | 7.1 | 9.8 | 7 of 12 |
| Gemini 3.5 Flash-Lite | 12 | 5.3 | 4.9 | 5.5 | 6.1 | 9.5 | 4 of 12 |
| Groq gpt-oss-120b | 4 | 6.0 | 5.5 | 6.2 | 6.2 | 10.0 | 2 of 4 |

## Learning review

| Provider | Rules the code accepted | Judge's score of them |
|---|---|---|
| GLM-4.7-Flash (local) | 2 | 0.5 |
| Gemini 3.5 Flash | 0 | - |
| Gemini 3.5 Flash-Lite | 0 | - |
| Groq gpt-oss-120b | 0 | - |

- GLM-4.7-Flash (local): "never starts with 'me'" (cites 2 decisions)
- GLM-4.7-Flash (local): "always include an image (nano banana 3)" (cites 2 decisions)

## What they wrote

All of it is public material: posts and stories that were already on X or the web.

### reply 1: @Kalshi: BREAKING: Manhattan two bedroom apartments hit a record $8,746 average rent

**GLM-4.7-Flash (local)**

- (8.3, grounding 10) my whole app's monthly burn is about that, no way devs can afford this
- (4.5, grounding 10) i moved to a studio with a shared kitchen last year, fr

**Gemini 3.5 Flash**

- (6.9, grounding 10) is this being driven by corporate buying or are people actually signing these leases
- (6.4, grounding 10) nearly $9k average for a 2bhk is insane when median income anywhere else can barely cover half of that

**Gemini 3.5 Flash-Lite**

- (8.2, grounding 10) how are junior devs even supposed to live near any tech hub anymore lmao
- (7.5, grounding 10) thats more than a full backend dev salary in most cities fr

**Groq gpt-oss-120b**

- (5.2, grounding 10) i was just haggling a 2BR lease and the landlord tossed in a free gym pass to make that number palatable.
- (4.2, grounding 6) the $8,746 avg for a 2‑bedroom now tops the typical 1‑bedroom rate in Manhattan, which hovers around $6.9k.

### reply 2: @Kalshi: JUST IN: Elon Musk calls the 15% premium on SpaceX Tesla merger “fake news"

**GLM-4.7-Flash (local)**

- (5.7, grounding 5) elon never calls anything fake news that's exactly what he calls 'woke' nowadays
- (4.7, grounding 10) are we just calling everything fake news now when it's not what we want to hear?

**Gemini 3.5 Flash**

- (4.5, grounding 10) where did that 15% number even originate from in the first place?
- (3.6, grounding 10) funny watching market sentiment shift in seconds just because he tweeted two words.

**Gemini 3.5 Flash-Lite**

- (4.7, grounding 10) every time a merger rumor drops the group chat loses its mind for a solid hour
- (3.8, grounding 10) where are people even pulling these numbers from at this point

**Groq gpt-oss-120b**

- (3.9, grounding 10) if the premium truly was 15%, what concrete synergies are they counting on to justify that jump?
- (3.1, grounding 0) the merger was announced at a $24.5 billion valuation, which translates to roughly a $3.5 billion premium over Tesla's market cap at the time.

### reply 3: @cocktailpeanut: Great detailed comparison between Nano Banana 3 (Google) and LayerGen (Local AI) for image layer operations

**GLM-4.7-Flash (local)**

- (unscored) nano banana is just a wrapper for tensorflow and onnx, you have to convert manually anyway.
- (unscored) i tried running a layer model locally and the ram usage killed my browser tab.

**Gemini 3.5 Flash**

- (unscored) running layer extraction locally beats cloud latency every time, especially when tweaking designs frame by frame.
- (unscored) local tools take a bit to set up but not having to pay per API call for quick image edits is a huge win.

**Gemini 3.5 Flash-Lite**

- (unscored) running layer ops locally on consumer hardware is brutal without proper vram management though
- (unscored) tried local gen for this stuff last week and the memory spikes nearly crashed my machine fr

**Groq gpt-oss-120b**

- (unscored) both nano banana 3 and layergen keep the alpha channel intact, so you can stack results without extra matte passes
- (unscored) i ran layergen on a 3090 and the latency jump was noticeable when switching from 4k to 8k textures

### reply 4: @WatcherGuru: JUST IN: Anthropic says the risk of AI causing catastrophic harm has increased.

**GLM-4.7-Flash (local)**

- (7.8, grounding 4) we literally just had a model hallucinate a 50k line bug in prod. the risk is real, but it feels more like incompetence than sentience.
- (3.9, grounding 4) are we measuring risk based on capability or probability, and how do you weigh the 90% uptime vs that 1% doomsday scenario?

**Gemini 3.5 Flash**

- (5.3, grounding 8) are they pointing to misuse like cyber attacks or actual capability runaway in the new policy?
- (3.5, grounding 8) seeing how fast claude handles complex multi-step tasks lately, this shift actually makes sense from a dev perspective.

**Gemini 3.5 Flash-Lite**

- (6.5, grounding 8) every time they drop a warning like this we just end up waiting another month for a bigger api drop lmao.
- (5.9, grounding 7) at what point do internal safety metrics actually start pausing releases instead of just being blog posts?

**Groq gpt-oss-120b**

- (5.3, grounding 0) anthropic’s internal survey this quarter saw a 12% jump in perceived existential risk, up from 8% last year.
- (3.9, grounding 8) if the risk curve steepens, what concrete safeguards are they adding to the next model release?

### reply 5: @sama: Think how happy you'll be for actual GPT-7!

**GLM-4.7-Flash (local)**

- (5.2, grounding 5) does it run locally on my gpu or is it still a cloud rental?
- (5.0, grounding 4) the code generation is already near 2026 levels, we need the context window first

**Gemini 3.5 Flash**

- (7.3, grounding 9) man I just want my current pipelines to not randomly time out before we jump three generations ahead.
- (6.7, grounding 8) are we talking about an actual architecture shift by then or just scaling the same transformer stack?

**Gemini 3.5 Flash-Lite**

- (8.2, grounding 9) at the rate we update api versions we'll still be migrating legacy code when 7 drops
- (7.9, grounding 8) bro we are still waiting for gpt-5 to fix our production bugs reliably

**Groq gpt-oss-120b**

- (5.3, grounding 8) gpt-4 dropped in mar 2023, gpt‑5 still rumors – a full two‑year jump to gpt‑7 would be wild.
- (5.2, grounding 8) i've already got a dozen pipelines built around gpt‑4, wondering how much refactor gpt‑7 will force.

### draft 6: OpenFace – a permanent archive for open-source AI models

**GLM-4.7-Flash (local)**

- (6.8, grounding 10) is anyone actually seeding openface or is this just a cool idea for my side project that no one will touch
- (6.7, grounding 8) every ai engineer: > we need custom infra, vector DBs, edge functions  openface: just use a torrent client lol

**Gemini 3.5 Flash**

- (8.0, grounding 10) OpenFace lets you stream-hash public model files in RAM with zero disk usage to create signed torrents. anyone actually tried running an independent seeder node yet?
- (5.7, grounding 10) OpenFace running a whole model archive on zero central weight storage for $40/mo in VPS costs  using BitTorrent v2 swarms and Ed25519 signed torrents to keep open weights permanent is actually brilliant

**Gemini 3.5 Flash-Lite**

- (7.0, grounding 10) OpenFace backing up models using SHA-256 verified multi-source downloads means we finally have a way to save open weights from getting silently deleted  ik ill never get a response back from companies when they take down their old repos
- (6.8, grounding 8) AI startups: we need 500 million dollars in compute credits for distributed storage OpenFace: MIT-licensed BitTorrent swarms and a 50 dollar VPS

**Groq gpt-oss-120b**

- (8.2, grounding 10) mirroring open weights via BitTorrent is clever, but zero central storage still means you rely on volunteers. if the swarm dries up, your model vanishes
- (7.5, grounding 10) anyone already running OpenFace on a cheap droplet? how much disk did you allocate before hitting the auto‑adopt limit?

### draft 7: Gemini Transcribe 1

**GLM-4.7-Flash (local)**

- (3.8, grounding 7) my company finally wants to build a voice agent, and i have to explain why "background noise" is still a hard problem after 50 years  and then i see "2.6% werr" in the docs like bro
- (3.3, grounding 10) gemini transcribe live 1 and gemini transcribe 1 are released today, but they named them wrong  my favorite part: the "2.6% word error rate" stat

**Gemini 3.5 Flash**

- (8.2, grounding 10) Gemini Transcribe Live 1 claims #1 on Voice Arena for streaming WER across 88 languages  anyone running voice agents in production actually switching off Deepgram for this yet?
- (7.6, grounding 10) Gemini Transcribe 1 supporting 8-hour batch audio is huge for devs, but the real test is background noise handling  if it can actually transcribe phone calls cleanly at 2.2% WER, half the custom Whisper wrappers on GitHub are obsolete

**Gemini 3.5 Flash-Lite**

- (8.0, grounding 10) Gemini Transcribe Live 1 hitting a 2.6% streaming WER on Artificial Analysis Meanwhile my local whisper model hallucinating entire paragraphs when someone drops a pen
- (5.3, grounding 10) Google launching Gemini Transcribe Live 1 with 88 supported languages while i still struggle to build a basic local mic input that doesn't crash on background noise

**Groq gpt-oss-120b**

- nothing usable

### draft 8: Anthropic CEO Dario Amodei wants to destroy open LLMs through the TRACE Act

**GLM-4.7-Flash (local)**

- (7.2, grounding 9) if this passes, running qwen ggufs on my local hardware to save money counts as a foreign threat fr that's how dumb that sounds
- (5.5, grounding 10) anthropic employees donated $45,750 to the congressmen backing the trace act in 2025 real political economy is beautiful

**Gemini 3.5 Flash**

- (8.0, grounding 10) Anthropic employees: donating $45,750 to US politicians pushing the TRACE Act  Meanwhile me: running quantized Qwen models locally because I can't afford API limits all day
- (6.9, grounding 9) banning Chinese open models via the TRACE Act to prevent hacking is so absurd when Qwen literally carried local AI development this year  quantized models on hugging face aren't national security threats, people just want fast code completion

**Gemini 3.5 Flash-Lite**

- (7.7, grounding 10) Hugging Face recorded 39.6 million monthly GGUF downloads for Qwen, beating Gemma and Llama combined.  now the TRACE Act wants to treat quantizing those models as a compliance issue
- (5.9, grounding 10) Hugging Face: 39.6 million monthly GGUF downloads for Qwen Meanwhile Washington: let's pass the TRACE Act to register every user

**Groq gpt-oss-120b**

- nothing usable


## Recommendation

Read this with the sample in mind: 5 posts, 3 stories, 1 learning review, one judge from the Gemini family, and a judge call for one reply task that timed out (reply 3 is unscored). The gaps are large enough to act on, not to bet on.

What the numbers say:

- **Gemini invents less.** Grounding, the reviewer's check that every fact is in the source, was 8.8 to 9.1 for Gemini replies against 6.8 for GLM and 6.9 for Groq, and 9.5 to 9.8 for Gemini drafts against 7.6 for GLM. This is the problem the reply-context work set out to fix, and the claim check already catches part of it.
- **Gemini 3.5 Flash-Lite is the best reply writer here**: weighted 5.9, voice 7.1, 4 of 12 options would clear the engine's bar (GLM 1 of 11, Gemini 3.5 Flash 3 of 12, Groq 0 of 12), in 1.4 s against GLM's 2.4 s.
- **Gemini 3.5 Flash is the best post writer without the profile**: weighted 6.0, specificity 7.1, grounding 9.8, 7 of 12 kept against GLM's 2 of 12. Flash-Lite is behind it (5.3).
- **Groq gpt-oss-120b is the fastest (about 1 s) and the least reliable.** It put invented numbers in replies (grounding 0 and 6 on two options) and was skipped twice for its own limit: the 6,000 tokens a minute set in `[providers.groq.limits]` is below one writer call. Raise it to what the Groq console shows before relying on it. It is a fallback, as intended.
- **Learning review: keep it on GLM.** Only GLM proposed rules (two, scored 0.5 of 10 by the judge, so not good ones); the three cloud models proposed none from 7 decisions. The real review also reads rejections, edits and reasons, which must not leave the machine, so this test could not be fair to anyone.
- **GLM is not out of the race**: it is free, private, and its drafts here were written without the profile that makes them sound like him. The benchmark cannot say how much the profile helps.

Routing to use:

| Purpose | Route | Why |
|---|---|---|
| Reply, quote | `gemini:gemini-3.5-flash-lite`, `gemini:gemini-3.5-flash`, `glm`, `groq:openai/gpt-oss-120b` | Best and least inventive on public posts; GLM is the free fallback with the full profile; Groq last |
| Post drafts with the profile | `glm` | The profile and what he taught it are private. If drafts matter more than the profile, a Gemini 3.5 Flash draft without it scored far higher; try it as a second opinion |
| Chat, learning | `glm` | Private, and the cloud models did no better |
| Vision | `gemini:gemini-3.5-flash-lite`, then `3.5-flash`, `3.1-flash-lite` | As built; Groq has no vision model |
| Embeddings | `gemini:gemini-embedding-2` | As built |

The shipped `[routing]` still puts `glm` first for reply and quote, so nothing leaves the machine unless the local model fails. To follow the table, move `glm` after the two Gemini models in the `reply` and `quote` routes. That spends the free Gemini quota on every reply and sends every suggested post to Google; the usage tracker in Settings shows the cost in requests.
