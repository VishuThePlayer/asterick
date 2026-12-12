# Research: getting more views on X after Premium (Grok + the Denche2005 post + his own pages)

Date: 2026-12-12. Gathered read-only through Comma (no posts, replies, likes, follows or settings touched).
Caveat: every Grok statistic below is Grok quoting third-party sources (Mackenzie Bowes catalogue, Postpone, Buffer, "Mendi Research", Ark Media, Grok citing X's open-source ranking code). I could not verify any of them. Treat as hypotheses to test with his own analytics, not facts.

## 1. His account today (measured by x_read_timeline, 33 of his posts/replies from the last ~14 hours)

- Display name "High Sylvie", bio "upcoming software developer lmao", 36 followers, 161 following, 527 posts, joined Nov 2021. Account analytics page says: "Detailed engagement metrics become available once you reach 50 followers." Only shown: verified followers 8 (the other small numbers were unlabelled). So no impressions, engagement rate, follower trend or top-post numbers exist in X's analytics yet. Numbers below come from per-post view counts instead.
- Views on his 33 items: median about 14. Distribution: 4-30 views for most; 40-360 for about ten; 685 ("new era of engineering ahh moment by @xQc"), 2,597 ("Claude playing gta 6" reaction), 3,357 ("Anyone in chat can explain what this guy is really tryna build brah"). Likes: 0 on most; max 5. Replies received: 0-2.
- Original (non-reply) posts: 7-14 views each ("running GLM-4.7-Flash... what context sizes are you guys getting", "Give me your any website... protfolio Vishu.ucom" at 8, "every single feature chatgpt adds now costs 20 a month:" at 9, "Hey guys, 22 engineer..." at 27).
- Replies: views track the parent post's traffic, not reply quality. Short vague reactions under hot posts got 86-258 ("The pivot is actually insane" 86, "This is getting way too common lately" 258, "2028 is coming way faster than we think" 43). Specific technical questions under smaller posts got 4-101 ("is this a native comfyui implementation or just another api wrapper node?" 101, "have you tested astra on actual agent loops" 11). So in this sample the generic reactions drew MORE views than the specific questions, but both are tiny and neither produced likes or follows. The view gap is almost certainly parent-post size and reply position.
- Observed problem in the data: a lot of replies are sent to posts that were already hours old or to mid-size posts (the cheap-to-be-seen window is the first 15-30 minutes of a climbing post, per Grok).
- Typos on live posts: "protfolio", "Vishu.ucom", "sneak peak".

## 2. The Denche2005 post (x.com/Denche2005/status/2131531981368500630, 5 AM Dec 12 2026, 9,056 views, 112 reposts-ish counters)

The text (read through get_page_text): pick 1 niche you know better than most; get Premium on day 1; build a Grok bot that finds viral formats from small accounts; steal the format, never the words; post a lot, and once posts hit 400-600 views go to one an hour; reply under accounts 2-10x your size every day; hit 500 verified followers and 500K verified impressions; apply to Original Content Rewards; post real numbers every payout; sign up to creator platforms and sell sponsored posts; package what you learned into a product; do it next to a 9-5. Claims 0 to 11K followers in 76 days and $7,910.64 across 3 payouts (self-reported, unverified, and it is a growth-advice post that itself farms engagement).

Lessons that are usable and consistent with what Grok found:
1. One niche. Vitthal's feed mixes local LLMs, memes, predictions, politics-adjacent news. Pick local AI / building Asterick / Rust+TS dev.
2. Steal formats, not words. Format mining from small accounts that went 5-10x their median is exactly what Asterick's study/remix modules can automate.
3. Volume ramps with proof: once posts reach 400-600 views, raise cadence (one an hour). He is nowhere near that: his originals get under 30 views. So cadence is not yet his lever; format and the cold-start window are.
4. Replies under accounts 2-10x his size, not 1000x. Replying under million-view posts buries him; 2-10x accounts are where a reply can actually sit near the top and get read. (36 followers means 70-360 follower accounts, which is a thin pool; realistic target is 500-20,000.)
5. The monetisation gate is 500 verified followers and 500K verified-user impressions in 90 days (see section 4). He has 8 verified followers. This is the real long-term milestone; replies do not count toward it.

## 3. Grok conversation (8 turns, Grok Auto, via Comma; answers condensed)

Q1 "Look at @vishubissa1's recent posts and replies. Why are they getting few views, and what specifically should change?"
A: Very low follower count plus low-signal reactive posts. Originals get 7-40 views; the hundreds come from replies riding bigger posts and do not build the profile. Recurring problems: typos, vague "follow me, I'm building something cool", one-liners with no hook or proof, mixed topics. Fix: clear bio ("Building free local-first AI tools | ..." style), pin a post with a demo, post proof not reactions (turn the GLM post into real context lengths and tok/s with a screenshot), media on posts, spelling, cut pure reaction replies, content mix 50% progress/results, 30% tips/comparisons, 20% questions. (Note: Grok said he'd posted "sneak peek... follow me" and a "Satoshi quote"; those exist in his history but I did not see them in this window.)

Q2 "Which formats are working for small tech/AI/building/crypto accounts? Specifics, numbers, IST times."
A (all Grok-cited, "multiple" = likes vs that author's own median; sample size in brackets): reference list with "save this" 9.2x [31]; short demo video 8.0x [76]; paste-this prompt 7.6x [50]; single repo spotlight 6.7x [29]; paper/release summary with one key idea 6.3x [102]; "I measured" own numbers 6.0x [40]; agent-built project story 5.6x [25]; local/open-model conviction take 5.3x [44]; short hot take 4.9x [320, most common, reliable floor]; reproducible experiment 23.7x [9, high variance]. Video posts 28.1x vs 1.7x without (790 tech launches, Ark Media). Underperformers: pure reaction replies; vague "building something cool" posts; long threads (first post of a thread got 56% fewer views than singles in a 33-account study). Best IST window: 8-10 pm, Mon-Wed; secondary 9-11 am; weekends about 22% lower than Wednesday.

Q3 "Reply strategy at 36 followers: length, timing, structure; does Premium rank replies higher? Measured vs guessed."
A: Documented ordering inside a conversation: (1) replies from accounts the viewer follows that the author replied to, (2) verified/Premium accounts, (3) everyone else, then a model scores like/reply/repost vs mute/report. X describes a "slight preference" for verified replies. Published For You code has no Premium multiplier for main-feed scoring, and replies from non-followed accounts do not travel into strangers' feeds; they are seen only by people who open the thread. Buffer 18.8M-post study: median impressions under 100 non-Premium, about 600 Premium, over 1,550 Premium+ (correlational). Timing: first 15-30 minutes on a climbing post (practitioner consensus). Length: first line 60 characters or less, 1-4 short sentences total. Structure that worked (a 35-reply "Mendi Research" sample, 3.2x engagement for "extension" replies vs disagreement replies): lead with the point, add one thing the thread lacks (your own number, a short example, a question the author can answer in a line, a correction with source). Avoid "great post", pure agreement or disagreement, emoji-only. Profile visits about 2 per 1,000 reply impressions in that sample. (First answer cut off mid-sentence at "Timing"; I re-asked and got the above.)

Q4 "How does X treat a brand-new Premium account at about 36 followers? Documented vs guessed."
A: Documented (Grok citing X's open-source code): a cold-start boost exists for original posts (not replies/reposts) from accounts under 50K followers, posts under 2 hours old with under 200 Home impressions, and above the bottom roughly 3% on early engagement; at most one per For You feed, lifted to roughly position 15-16, chosen by Thompson sampling on early like rate. No account-age penalty in that logic. Premium gives reply prioritisation, not a For You multiplier; verified status seeds user-credibility PageRank. No explicit penalty for heavy posting/replying, but author-diversity decay (extra posts by the same author score lower in one feed), a 0.75 out-of-network weight, and large negative weights for mute/block/report/not interested (report about -234). Guesswork: Premium's real reach lift is small under about 1,000 followers; low-quality reply spam can still trigger filters.

Q5 "Rewrite 3 weak originals using the formats you named; keep my real facts (16k ctx at 32 tok/s, sometimes 32k at 22-27 tok/s)."
A: Grok produced three near-identical posts repeating the spec line, plus invented claims ("I turn sites into cleaner versions using local models", "same workflow, zero extra fees").

Q6 (pushback: repetitive, invented claims; redo #2 and #3; critique his reply style with real examples)
A: Revised #2 "Every single feature ChatGPT adds now costs $20 a month. (My RTX 5070 Ti doesn't send invoices.)" Revised #3 "I redesign sites. Portfolio: Vishu.ucom. Send me a link if you want to see what I'd change." Reply critique: good = "is this a native comfyui implementation or just another api wrapper node?" (specific, shows the space) and "Are they just burning too much cash on training now" (short, pointed). Weak = "The pivot is actually insane" and "This is getting way too common lately" (generic, nothing to answer, no information). Strong replies ask a precise question or make a concrete observation.
My take: Grok's rewrites were weak (it needed pushback, and #3 still hype-promotes; the usable core is "lead with the measured number" and "one joke/contrast"). The critique matches reply.md's own "say something the thread has not" rule.

Q7 (pushback: my best reply, "That's crazy thing to witness", got 12,180 views; reconcile; what to optimise; ratios; monetisation rules)
A: Agreed that the 12K is parent-post traffic plus early position; reply quality drives likes, replies-back and profile clicks, not impressions. At 36 followers optimise follows first, then profile visits, not raw views. Expected ratios (guesses, not measured): 2-8 profile visits per 1,000 reply impressions; 0.2-1.5 follows per 1,000 reply impressions; 3-12 follows per 100 profile visits. Original Content Rewards: 500 verified followers; 500,000 Home-timeline impressions from verified users in the last 90 days; active Premium/Premium+/Business; replies are excluded from the 500K and from earnings; original content, 18+, eligible country; payout from unique Premium-user views, at least 50% of post visible, every two weeks, $30 minimum.

(Turn count: 8 including the "continue" re-ask. Page-text capture in Grok caps near 9,200 characters, so later turns were read by starting from the conversation's tail or via screenshot; see section 7.)

## 4. What Premium changes for him (Grok + X-published info; I did not open the Subscription or settings pages)

- Reply prioritisation: "slight preference" within a thread over non-verified accounts. Ranks below replies from people the viewer follows who the author replied to. Larger on higher tiers. This only helps replies, and only for people who open the thread.
- Verified badge: social proof on profile visits and in replies; seeds user-credibility score. His 8 verified followers matter more than the other 28 for monetisation.
- Longer posts and editing: available with Premium; I could not verify limits through Comma (see section 7). Long-form is not the bottleneck at 36 followers.
- Analytics: still gated at 50 followers regardless of Premium (page says so). Creator Studio is in the left nav; I did not open it (listed as a link only).
- Monetisation: Original Content Rewards needs 500 verified followers and 500K verified-user impressions over 90 days; replies excluded. This is months away; do not optimise for it yet, but it argues for original posts over replies long-term.
- Net: Premium is a small multiplier on a base of 7-14 views. It will not fix originals. Format and the 2-hour cold-start window do.

## 5. Proposed prompt edits (not applied; exact text)

### reply.md

Why: today's file tells the model to imitate "That's crazy thing to witness" because it earned 12,180 views, but that number came from parent-post traffic (his own data and Grok agree). Reactions are fine as one slot, but the other slots should add something checkable and the first line should carry the point. Also his generic reactions ("insane", "too common") earn no profile visits.

Edit 1. Replace the paragraph
`His best replies are short reactions sent early: "That's crazy thing to witness" (12,180 views), "What is this guy doing 😭". Write like the examples below, not like an analyst.`
with
`His reactions get seen because of the parent post's traffic, not the wording, and they never earn a profile visit. A reply earns a visit when it adds one thing the thread lacks. Write short, human, in his voice, not like an analyst, but give the reader something to answer or check.`

Edit 2. Replace the four-option list (1-2 reaction, 3 take, 4 question) with
```
1. reaction: 3 to 9 words, what he would blurt out. It must name something specific from the post (a number, tool, name, claim). "Insane", "crazy", "too common", "wild" alone are not allowed.
2. add: one concrete thing the thread lacks: a number from his own runs, a one-line example, or a correction. Use only facts in the post, CONTEXT, or his profile facts below.
3. take: one line agreeing or disagreeing with a reason. No story about himself.
4. question: under 12 words, one that the author can answer in a single line and that shows he knows the subject (e.g. "native node or an API wrapper?").
```
(Keep the existing sentence about swapping the take for add when CONTEXT has a result; it now duplicates option 2, so merge: option 2 is always allowed when a fact exists, otherwise use a second take.)

Edit 3. Add under Rules:
```
- The first 60 characters must carry the point. No warm-up ("Honestly", "I think", "Wow").
- Never write a reply whose only content is agreement, awe or "this". If nothing specific can be said, return a short reaction naming the specific thing, or skip.
- Correct spelling. No "lmao" padding, no emoji unless the post itself is a joke where one emoji is the reaction.
```

Why each: Q3/Q7 (point first, extension beats agreement/disagreement 3.2x in the cited sample, generic reaction earns nothing), his own data (generic replies 43-258 views, 0 likes, 0 follows).

### writer.md

Why: the file already encodes sendable/answerable and concrete-detail rules (good). Missing: (a) an artifact format ("I measured" with his real numbers, the one Grok and his niche data rank highest that he can do today), (b) a ban on audience-poll questions that give nothing first (his GLM post asked for others' numbers and withheld his own), (c) self-promo/portfolio/"follow me" ban, (d) the cold-start window.

Edit 1. In "Formats", add as format 7 and mention it in the JSON enum:
```
7. measured: his own number first, one honest line after. Only numbers in PROFILE or the source ("16k context at 32 tok/s on a 12 GB 5070 Ti, 22-27 at 32k"). No invented benchmarks. Attach a screenshot/terminal capture when he has one (media: image).
```
and change the JSON `"format"` enum to `reaction|contrast|discovery|take|recognition|question|measured`.

Edit 2. Replace format 6 text with
`6. question: give your own data point or a specific claim first, then ask. Never post a bare poll ("what context sizes do you get?"): a question with nothing offered gets 7-14 views.`

Edit 3. In "Never", add:
```
- Self-promotion: "my portfolio", "follow me", "DM me", "send me your site", site links, "I'll turn it into a masterpiece". Hype words: masterpiece, insane, crazy, mind-blowing.
- Claims about what he built or can do that are not in PROFILE.
- Typos; proofread every post.
```

Edit 4. In "What X rewards now", append:
`Originals get one cold-start window: roughly the first 2 hours. The first line and any media must stand alone; one post per slot, never two in a row.` (Scheduler should also prefer 8-10 pm IST Mon-Wed and 9-11 am IST, per Grok/Postpone; unverified.)

## 6. Other X Manager changes, ranked by expected impact

1. Reply targeting: only reply under accounts roughly 2-10x his size (500 to about 20K followers) and only to posts under about 30 minutes old and still climbing; skip posts older than 2 hours and mega-viral posts. Expected: largest single lift in reply visibility; he is currently buried under Kalshi-scale threads. (Source: Denche post, Grok Q3.)
2. Shift the mix from replies to originals with an artifact: 1-2 "measured" or demo/screenshot posts a day from his real local-LLM/Asterick work, scheduled 8-10 pm IST. Originals are what the cold-start boost and OCR count. Expected: gets originals from 7-14 views toward the hundreds if the boost fires; unproven.
3. Reply quality gate: reject any reply with no specific noun/number from the post, any reply on the "insane / too common / crazy / wild" pattern, any with typos. Add this to verify_replies.md as a hard fail. Cheap and removes the weakest 30-40% of current output.
4. Profile fixes (manual, one-off, Vitthal): real bio stating niche + proof, pinned post with a demo, display name that matches (currently "High Sylvie"), fix the "Vishu.ucom" typo. Profile conversion is the stated limit at 36 followers (Grok Q3).
5. Stop self-promo originals ("give me your website", "follow me", "sneak peek"): hard-ban in writer.md and autopilot_post.md.
6. Track real outcomes in Asterick: per-post views at 1h and 24h, profile visits and follows where available once he reaches 50 followers (analytics unlocks then), to test Grok's unverified ratios (2-8 visits and 0.2-1.5 follows per 1,000 reply impressions). Use his own medians as the baseline, as the format study does ("multiple vs own median").
7. Format mining (the Denche idea): extend study/remix to log posts from 500-5,000 follower accounts that hit 5x their median, store the format (not the words), and feed the top formats into writer.md's exemplars. Medium effort, compounding.
8. Cadence ramp rule: stay at 3-5 quality originals/day until posts routinely reach 400-600 views, then raise (Denche). Do not raise volume now; diversity decay and mute signals punish low-quality volume.
9. Niche discipline: drop predictions/politics/random news from the autopilot topic list; keep local AI, Rust, TS, building Asterick, agent tooling.
10. Premium-specific: nothing to build; do not claim Premium as a lever. Revisit when he has 500 verified followers.

## 7. What Comma could not do or lacked

- Could do everything asked except the following.
- read_article on the status URL returned "No article text found... Try get_page_text" (isError true); navigate + get_page_text worked.
- Analytics page (x.com/i/account_analytics) is gated by X to 50+ followers; only "Verified followers 8" showed. get_page_text returned the unlabelled small numbers without labels, so only the verified-followers figure is certain. No impressions, engagement rate, follower trend or top posts exist to read.
- x.com/i/premium_sign_up redirected to the Home timeline (no pricing/feature page was read); I did not open Subscription, Creator Studio or settings, so Premium feature limits (post length, edit window, tiers) come from Grok, not X pages.
- Grok page: get_page_text caps near 9,200 characters of the whole page, so once a chat got long the newest answer was truncated (Q3's answer cut mid-word). Workarounds: new chat or screenshot (screenshots are small; scroll amount barely moved the view).
- `key` needs the arg `keys` ("Enter"); `key` with `key` pressed nothing. Typing into Grok's box worked normally; the first answer took about 50 seconds and `wait` refuses ("Not needed").
- x_read_timeline on his /with_replies page returns only about 70 items, includes others' posts, and gives no per-reply parent info; bookmarks null, verified null. profile "Posts" tab text returned empty via get_page_text (feed is lazy-loaded).
- No tool for reading Grok's "Copy message" output or clipboard.
