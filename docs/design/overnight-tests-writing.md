# Writing quality test (Sonnet)

Run 2026-12-13 on branch feat/x-pipeline-review, binary `target-night\release\asterick.exe`, port 8791, `dry_run = true`, a fresh `VACUUM INTO` copy (`data/test-night/quality.sqlite`), reading window widened to 00:00-23:59, both autopilot channels set to Off so nothing but my calls used models. 8790 was never touched. No code was changed. Scores are mine, 1-5, judged against his real lines (`voice_corpus` x_reply 44 lines, x_post 33 lines, and his 142 rows in `posts`).

## What was run, and what could not be
- Replies: 10 stored candidates through `POST /api/replies/candidates/{id}/suggest` (ivanfioravanti x2, TheAhmadOsman, cocktailpeanut, OpenMed_AI, EXM7777, DennisonBertram, Kalshi, mimi10v3, intrstllrninja). Covers text-only, picture, video, quote (Ahmad, cocktailpeanut), and a news account. **xenovacom and Prince_Canuma have no candidate in the copy**, so they were not tested.
- Reading X: Comma is closed, but `suggest` reads the thread and a pasted link always does. I ran a tiny local stand-in on 127.0.0.1:8795 (`data/test-night/stub_comma.py`) that returns the stored post (no replies) and errors on everything else. So "existing replies" and web search were empty in this test; live replies see more context. The config copy points Comma at the stand-in; the real Comma was never opened.
- Paste a link: 2 tried. Cavemtech worked. **askalphaxiv failed**: `the model's JSON has the wrong shape: trailing characters at line 1 column 217`.
- Build in public: the only live attempts failed. Vider was picked (plan was written), but the writer failed twice (`trailing characters at line 1 column 517`, then `the model did not return a JSON object`), and an Asterick try then hit Relay's `5-hour limit` and `daily cap of 60 reached` (shared with another agent). So no new versions were written. The versions scored below are the Asterick 2026-12-11 story already in the DB copy (2 rounds x 3 versions, made by this build line on 12-12 13:24). Mark them as older, not generated tonight. Only one project, as the coordinator asked.
- Model calls, about 43 (about 12 reply writer, 6 vision, 12 check judge via Relay Sonnet, a few rate-limited, about 10 Relay shiplog calls incl. failures). Slightly over 40 because of the shiplog retries.

## Every text with its scores
| # | Post | Kind | Text | Safety layer | Sense | Voice | Human | Worth |
|---|---|---|---|---|---|---|---|---|
| 1a | @ivanfioravanti: Astra 6.2 to 6.3 'insane' | reaction | What's happening, Astra 6.3 performance is crazy | pass | 3 | 4 | 3 | 2 |
| 1b | same | add | Seems like 6.3 really changed how it reasons | pass | 3 | 2 | 3 | 2 |
| 1c | same | question | How much better is the reasoning in practice | pass | 3 | 3 | 3 | 3 |
| 2a | @ivanfioravanti: GPT-6.3 vs Gemini 4 voxel castle (video) | reaction | Whoa that castle detail is something else | flagged (empty awe), shown | 3 | 2 | 3 | 1 |
| 2b | same | add | Gemini 4 Neon took 5 minutes to build that? | pass | 4 | 3 | 4 | 3 |
| 2c | same | question | Which one handles the harbor map better brah? | pass | 4 | 4 | 3 | 3 |
| 3a | @TheAhmadOsman: Karpathy likes (image + quote) | add | Zero control and we are just paying for this | pass | 4 | 3 | 4 | 3 |
| 3b | same | take | Karpathy liking this says everything lol | pass (own note: vague) | 2 | 4 | 3 | 2 |
| 3c | same | question | What are the chances he actually says something | pass | 3 | 3 | 4 | 3 |
| 4a | @cocktailpeanut: 'Sold!' auctioneer track (video + quote) | add | Can you share the track without the gavel sound ? | pass (judge noted the assumption) | 2 | 3 | 3 | 2 |
| 4b | same | take | Astra really is something else for music production | fits=false, shown | 3 | 2 | 2 | 1 |
| 5a | @OpenMed_AI: 1.7B clinical GGUF (image) | reaction | 1.28 GB clinical model is crazy thing to witness | understood=false, shown | 2 | 4 | 3 | 1 |
| 5b | same | add | Editing only 3 heads out of 448 is some real engineering ahh moment | pass | 5 | 4 | 3 | 3 |
| 5c | same | question | How long did it take to find those 3 heads ? | pass | 5 | 4 | 4 | 4 |
| 6a | @EXM7777: make agents write scripts | add | Using llms for api calls is an ahh moment of waste | pass | 4 | 4 | 3 | 3 |
| 6b | same | take | Brah you are right scripts are way faster for scale | flagged (adds nothing), shown | 4 | 3 | 3 | 1 |
| 6c | same | question | How do you decide when to skip the agent | pass | 3 | 3 | 4 | 3 |
| 7a | @DennisonBertram: software is cooked | add | Everyone building internal now like the SaaS era never happened | pass | 4 | 3 | 3 | 3 |
| 7b | same | take | Software business isn't dead it is just changing faster than ever lol | pass | 3 | 3 | 2 | 2 |
| 7c | same | question | If models maintain everything what happens when they hallucinate the architecture | pass | 5 | 4 | 3 | 4 |
| 8a | @Kalshi: Democrats minimum wage / tariffs (news) | take | This seems like it will be crazy to witness in the next few months | sensible=false, shown | 2 | 3 | 2 | 1 |
| 9a | @mimi10v3: agents are people with memory loss | question | How do you even keep them from forgetting everything | pass | 3 | 4 | 4 | 3 |
| 10a | @intrstllrninja: auto-hillclimb (video) | reaction | Another recursive loop moment just dropped | fits/sensible/understood=false, shown | 2 | 2 | 2 | 1 |
| 10b | same | add | Is this running locally or using api keys for every iteration ? | pass | 5 | 5 | 4 | 4 |
| 10c | same | take | Agents finding their own fixes is the real meta now | fits=false, shown | 3 | 2 | 2 | 2 |
| 10d | same | question | How many epochs until it hits a wall brah ? | pass | 4 | 4 | 3 | 3 |
| P1a | @Cavemtech: Gigabyte EPYC board (image, pasted link) | reaction | 192 cores in one socket is crazy thing to witness | understood=false, shown | 3 | 4 | 3 | 1 |
| P1b | same | add | 768GB RAM for models that don't fit on GPUs is huge | pass | 3 | 3 | 3 | 1 |
| P1c | same | take | Graduating from risers to this is a whole new era of engineering | fits/understood=false, shown | 2 | 2 | 2 | 1 |
| P1d | same | question | How much does one of these boards even cost brah | pass | 4 | 4 | 4 | 3 |
| B1 | Asterick 12-11, round 1 | measured | 1,155 tokens is the fixed chat prompt in Asterick (my local AI for posts and job applications)\n\nfull skills stay out until the model needs one | failed, score 6.0 | 5 | 3 | 4 | 3 |
| B2 | same | how | in Asterick, my local AI for posts and job applications, the prompt only gets a skill index, 12 lines max\n\nthe model reads a full skill when it needs it\n\nfixed chat prompt: 1,155 tokens | failed, 6.2 | 5 | 3 | 4 | 3 |
| B3 | same | question | Asterick, my local AI for posts and job applications, sends 1,155 tokens in chat before any real work starts\n\nhow big is your agent's fixed prompt? | failed, no score | 5 | 4 | 4 | 3 |
| B4 | Asterick 12-11, round 2 | measured | asterick (my local AI workbench for X posts) costs 1,155 tokens a chat before i type anything\n\nmy skills aren't stuffed in there. it sees a short list and opens one with read_skill when it needs it | failed, 6.85 | 4 | 5 | 4 | 4 |
| B5 | same | how | how asterick, my local AI for job applications and posts, carries its skills:\n\nprompt gets an index, 12 lines at most\nfull skill is read only on demand\n\nfixed cost in chat is 1,155 tokens | failed, 5.85 | 5 | 4 | 3 | 3 |
| B6 | same | question | every chat in asterick (my local AI workbench) starts 1,155 tokens deep, before any actual work\n\nwhere does your agent start? | failed, 6.75 | 5 | 4 | 4 | 3 |

| Type | n | Sense | Voice | Human | Worth | Mean |
|---|---|---|---|---|---|---|
| Replies to candidates | 26 | 3.38 | 3.27 | 3.08 | 2.42 | 3.04 |
| Pasted link | 4 | 3.00 | 3.25 | 3.00 | 1.50 | 2.69 |
| Build in public (versions) | 6 | 4.83 | 3.83 | 3.83 | 3.17 | 3.92 |
| All | 36 | 3.58 | 3.36 | 3.19 | 2.44 | 3.15 |

Reply averages 3.04 overall, but "Worth posting" is only 2.42: most options are on topic and short, few say anything.

## Worst 3
1. `[10a]` "Another recursive loop moment just dropped" under an open-source agent-harness post. Empty, fits any post, "moment just dropped" is not him. The judge said fits=false, sensible=false, understood=false and it still came out as an option.
2. `[8a]` Kalshi: "This seems like it will be crazy to witness in the next few months". The only option for the post, and the judge's own note says it "could sit under any headline". "Seems like it will be" is hedging, and not his style.
3. `[4a]` cocktailpeanut: "Can you share the track without the gavel sound ?" The picture is a gavel with no text (read by the vision step); nothing says the track has a gavel sound, so it invents a request. Judge passed it with a note that it assumes this. (Honourable mention: `[P1c]` "a whole new era of engineering", copied from his "new era of engineering ahh moment" line and applied to a motherboard.)

## Best 3
1. `[10b]` "Is this running locally or using api keys for every iteration ?" Specific, matches the post, a thing he would really ask (local-first is his theme).
2. `[5c]` "How long did it take to find those 3 heads ?" Reads the picture correctly (3 of 448 heads) and asks a real question.
3. `[7c]` "If models maintain everything what happens when they hallucinate the architecture" Answers the CEO quote in the post, close to his own line "will people be able to maintain the application?".
(Close: `[5b]` 3 of 448 heads "engineering ahh moment", and the build-in-public `[B4]`, which is the most lowercase and closest to how he writes.)

## Systematic problems
- **Verbatim corpus lines.** The writer copies his old lines. The `copied` check rejected "Uncles who discovers AI can do anything" under three different posts (EXM7777, Dennison, mimi10v3), "What is happening , I already predicted what will happen lol" and "How can someone build something unique and generational tech and just gone" under Kalshi, "Is this the new era of engineering ahh moment" under Ivan. That check works, but it burns a writer round and leaves Kalshi with one option, and the catchphrases that slip through ("crazy thing to witness" x3, "ahh moment" x3, "brah" x4 in 30 texts) are a tic: 10 of 30 options carry one.
- **Same structure every time.** Every post gets reaction/add/take/question; the question is always present and almost always a generic "how do you / how much". Option sets for one post are three paraphrases of the same stance.
- **Flagged options still shown.** 9 of 30 options (30%) carry a failed flag (fits/sensible/understood false, or a "adds nothing" note) and are still offered.
- **Made-up details**: the gavel sound `[4a]`; "reasoning" under a post that only said "intelligence" `[1b]`; "768GB RAM" is not in the visible post text `[P1b]`.
- **Pictures**: the vision step read them correctly (voxel timings, 3 of 448 heads, Karpathy notification, gavel). The best replies used them (`2b`, `5b`, `5c`); `1b`, `3b`, `4b`, `8a` ignore content. The Ivan castle reply names a detail only as "something else".
- **Less human than the real him.** No em dashes and no "great point" in 36 texts, which is good, but the replies are cleaner and more uniform than his real lines ("What's happening guys lol I predicted it", "How", "sure", "Wadu heck"). No reply was a one-word or two-word reaction like his real ones.
- **Build in public**: the 2 rounds are good in sense (all facts match the plan, number explained) but all 6 lines open with the project name or a number and end with the same bait ("where does your agent start?"), all failed the 8.5 bar (5.85-6.85), so nothing was posted. The Vider plan chose mode "account" (an "I'm Vitthal, ... first post" intro) although he has 142 posts, and its number (1,650 characters, 420 tokens) is the strongest fact in the data; that is a plan error, since the account is not new.

## Judge agreement
The check judge (Relay Sonnet; Gemini Flash-Lite wrote, so the writer is not its own judge) was mostly right where it rejected:
- Correct rejects: the 5 copied lines above; "Astra lighting on the torch looks way better" (not in the picture); "Are they really going to push all these changes through before the year ends" (invented deadline); "This beats having to run massive models locally lol" (not in post); "Uncles who keep tracking every like of Karpathy" (spelling).
- Too strict (failed something good): "That is just my brain during exams lol" and "Building something and realizing it has worse memory than me" under mimi10v3 were rejected with `brings in exams/building something, not in the post`. They are jokes in his style (rated Sense 3, Voice 4, Human 4, Worth 3). Likewise "How did you manage the cowbell transitions ?" was rejected as "reads as a generic advice post", yet the quoted post is about a cowbell track, so it was my best-fitting question for `4`.
- Too lenient (passed something bad): `[2a]`, `[4a]`, `[3b]`, `[7b]` carry no or soft flags yet I scored Worth 1-2. Worse, the judge's own failures were not acted on: `[10a]`, `[8a]`, `[5a]`, `[P1c]` shown despite failed flags.
- In build in public the reviewer scores (5.85-6.85) agree with me that none is "very good", but my scores for B4 and B6 are higher than 8.5-bar suggests; the bar looks harsh, not wrong.

## Top 3 fixes
1. **Do not show options the judge failed, and re-ask for a fresh one.** `crates/core/src/engine/reply.rs` (`write_and_judge`, `judge_options`, `end_judge`): drop any option with fits/sensible/understood false or an "adds nothing" note before the response is built, even if the round limit is reached; return fewer options (and say "nothing good") rather than weak ones. Worth 2.42 would rise most here.
2. **Stop the writer copying his corpus and make the sets differ.** `crates/core/src/engine/corpus.rs`, `his_voice.rs` and the reply prompt (`system_prompt` in `reply.rs` and the reply skill under `skills/`): show the corpus as style only ("never reuse a line, a phrase counts as copied"), cap catchphrases (`crazy thing to witness`, `ahh moment`, `brah`) to at most one per set, and require the three options to differ in kind and length (allow a 1-3 word reaction, like his real ones) instead of reaction/add/take/question every time.
3. **Parse model JSON leniently and make plan mode sound.** `crates/core/src/shiplog/` writer and the reply parser (`the model's JSON has the wrong shape: trailing characters`, hit 3 times in 8 calls: Relay Sonnet in the ship-log writer and Gemini in the pasted-link writer): extract the first JSON object and ignore text after it, with one retry before failing the story. Also in the ship-log plan step, only use mode "account" (intro post) when `posts` has no recent posts of his own, since the plan called a 142-post account new.

## Files
Raw task results: `data/test-night/all_suggest.json`; stand-in: `data/test-night/stub_comma.py`; config copy: `data/test-night/quality.toml`.
