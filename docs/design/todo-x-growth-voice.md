# Next: ship-log posting, X automation playbook, and learning how Vitthal talks

Written 2026-12-12 at the user's request, to start **after the running builders finish** (Vider, the
learning pipeline, the Suggestions/Automation pages). Nothing here is built yet.

## 1. What the user asked for

1. Take what is useful from AutoTweet's X automation guide (https://www.autotweet.io/guides/x-automation), without the paid X API.
2. Posting niche: **tech, mostly what he is building and shipping** (Asterick, Vider, Comma, Relay). That pipeline has to be cracked.
3. **Learn how he talks**, from his X posts and replies, X chats (DMs), LinkedIn messages, and WhatsApp, so drafts sound like him.

## 2. The ship-log pipeline (posts about what he builds)

Posts made from real work, not from news everyone covers. His own posts beat Asterick's (median 68 vs 4 views), and his best material is what he made himself.

Sources, all local and already partly collected:
- **Git commits** of his projects (`project_commits` already reads `C:\coding\asterick` and `C:\coding\portfolio`; add Vider, Comma and Relay). A day's commits become one "what I shipped today" candidate.
- **Builder reports and design notes** (docs/design, Vider docs): numbers worth posting, e.g. "8 of 9 first-try passes", "rendered 4 s of animation in 0.93 s", "1.3 MB JS sandbox".
- **Before/after evidence:** screenshots, contact sheets, and **Vider GIFs** (the chalk film, test clips). Media posts did worse in his stats (median 33 vs 64), so attach media only when it is the point.
- **Build-in-public episodes** (the existing backlog), now fed by fresh commits instead of a fixed list.

Pipeline:
1. **Collect:** each evening, gather the day's commits, notable numbers and media per project.
2. **Pick the story:** one concrete thing shipped or learned, with a number or a visible result. Skip days with nothing real.
3. **Draft** in his voice (section 4), using his top build posts as examples. Facts only from the collected material, so the existing fact checks apply.
4. **Gate:** the calibrated reviewer from the learner rebuild, plus the safety checks.
5. **Post** through Comma (Post press for autopilot, decided 2026-12-12), at his audience's best hours.
6. **Measure:** views at 2 h and 24 h feed the learner, so it learns which kinds of ship posts work.

## 3. What to take from the AutoTweet guide

The guide is a vendor's (it sells an X API scheduler), and its rule claims are its own. Useful parts:

| Idea | Use in Asterick |
|---|---|
| 3–5 posts a day for most accounts | Ramp up only as views justify it. Fable's review found his model-written originals at a median of 4 views, so start at 1–2 a day of ship-log posts and raise it when they hold his median. |
| Tuesday–Thursday often beat weekends for creator/B2B accounts; check your own data | Learn his best days and hours from `own_post_features` and schedule there. |
| Threads in the morning slot; they earn most engagement in the first 90 minutes | Weekly "what I built this week" thread in the morning. |
| Hooks: concrete numbers, contrarian claims, mistake confessions | Matches Parker's rules and his data; the ship log is full of numbers and mistakes. |
| Engagement rate = (likes + replies + reposts + bookmarks) / impressions; 2%+ for niche accounts | Add to Your posts next to the median views. |
| Follower change per week, reply-to-impression ratio | Add to Your posts. |
| Repurpose long material into posts | Design notes and builder reports become posts and threads. |

From the second AutoTweet page, "Twitter automation: complete guide 2026" (https://www.autotweet.io/blog/twitter-automation-complete-guide-2026):

| Idea | Use in Asterick |
|---|---|
| Cadence of 2–3 posts a day (the page also says 1–3 and 2–4; the first guide said 3–5) | Settles the ramp: 1–2 ship-log posts a day first, up to 3 when they hold his median. Never near its "50 a day" ceiling. |
| Weekly batch: one topic, seven angles (lesson, contrarian take, five-minute tip, question, behind the scenes, what I'm working on, what I want done by Friday) | A Sunday "week plan" in Suggestions built from the week's ship log: seven drafts from different angles, auto-scheduled across the week. |
| Thread factory: 2–3 thread ideas a week, scheduled Tuesday–Thursday mornings | The weekly "what I built" thread becomes 1–2 a week, Tue–Thu mornings. |
| Content mix: 40% value/tips, 30% stories/personality, 20% engagement (questions), 10% promotion | A target mix for originals, tracked on Your posts; promotion here means his projects' links and launches. |
| Pick 3–5 topics and stay on them | His topics: what he builds (Asterick, Vider, Comma, Relay), local AI and models, Rust, dev tools, his job search and career. |
| Content recycler: rewrite the top 10 posts of the last 90 days with fresh angles and new numbers, 30–60 days after the originals | An "encore" job: monthly, his best posts come back as new drafts with updated numbers, never as copies (the copy guard applies). |
| One idea, several formats (thread, single post, pinned post, quote of a trending post) | The ship-log story can come out as a single post and a thread; the strongest becomes the pinned post. |
| A sudden drop in impressions can mean reach was limited | Watch his 7-day median views; a sharp drop pauses autopilot and tells him, together with the reply-volume risk below. |
| The page says most early followers come from replying in other people's threads, which a tool cannot do safely | Agrees with Fable's review and his own numbers (best reply 12,180 views): replies stay the main growth engine; originals build the profile people land on. |

Recorded, not adopted:
- The guide says automation is sanctioned only through the official API, and that browser automation and **automated replies** break the terms or get down-weighted. The user chose browser automation through his own Comma and high reply volume (2026-12-12), knowing the risk. Watch for warnings, limits or falling reply views, and report them.
- "Random jitter of 10–30 minutes so it does not look like a bot": not adopted. Asterick does no stealth or anti-detection. Posts go out at the hours his audience is awake, chosen from his data.
- Its tone presets ("Professional, Witty, Provocative") are not used: the goal is one voice, his.

## 4. Learning how he talks

What "training" means here: Claude and the cloud models cannot be retrained. Asterick builds a **voice corpus** from his own messages and uses it three ways: a written style profile, the closest real examples shown to the writer for each draft, and measured style features (length, casing, emoji, slang, punctuation). A later option is a small local fine-tune (LoRA) of the GLM model on the corpus, if the profile and examples are not enough.

Sources, in order of ease and value:

| Source | How | Notes |
|---|---|---|
| His X posts and replies | Already read by Comma and stored | Public; the learner already uses them. |
| His X DMs | Comma reads the messages page in his logged-in browser | Keep **only his own messages**; others' words stay out. |
| LinkedIn messages | Comma, same way | Only his messages. Work-tone samples, kept separate from the casual set. |
| WhatsApp | WhatsApp's own **Export chat** (without media) gives a .txt per chat; he picks which chats | No scraping WhatsApp Web. Only lines he sent are kept; contact names and numbers are removed. |

Privacy rules for the corpus:
- Only his own messages, stored locally in the database. Never the other person's messages.
- Strip names, phone numbers, emails, addresses, OTPs, links, amounts and anything matching the secret filter before storing.
- Cloud models only ever see short, scrubbed snippets as examples, never whole conversations; the never-mention list still blocks a request.
- He reviews a sample of the corpus before it is used, and can delete any source.
- Keep tones apart (X public, X DMs, LinkedIn, WhatsApp casual), so drafts for X use the X-like ones first.

Output:
- `voice_corpus` (source, tone, text, features) and a short readable **voice profile** per tone on the Learned page.
- The writer gets the 4–6 closest real lines of his for each draft.
- A measurable check: a judge picks his real line vs a draft at about chance level means the voice matches.

## 5. Order, after the current builders finish

1. Ship-log pipeline (section 2), with Vider clips once Vider's Asterick hookup exists.
2. Voice corpus from X posts, replies and DMs (Comma), then LinkedIn, then WhatsApp exports he chooses.
3. Automation playbook bits (section 3): best hours and days from his data, the morning thread, engagement rate and follower change on Your posts.
4. Decide on the GLM fine-tune only if the profile and examples fall short.

## 6. Beta, after the current builders: a viral remix engine

The user's idea (2026-12-12): an engine that takes a viral post, with its images, and makes his own version of it, through personalising layers, so his account can ride what is working.

How it fits the rules already agreed (Parker's "steal formats, never words", X's original-content rule, the copy guard):
1. **Find:** outlier posts (5x or more their author's median views) from the format library planned in the viral playbook.
2. **Break down:** a model describes the format: hook type, structure, length, layout, and what the images do (a chart, a screenshot, a meme template, a before/after). The vision route reads the images.
3. **Personalise:** rebuild it around his own material, using his ship log, numbers and opinions (section 2) and his voice (section 4). The words are his and the facts are his.
4. **Images:** never reuse the original images. Make new ones in the same style: a screenshot of his own app, a chart from his own numbers, a Vider clip or GIF, or a meme template filled with his own text where the template itself is a common format.
5. **Guard:** the copy guard (wording overlap with the source), the fact checks, the reviewer, then the normal autopilot gate. In Suggestions the source post is shown beside the remix, so he sees what it was modelled on.
6. **Learn:** remixes are tagged, and their views at 2 h and 24 h tell the learner which formats work for his audience.

Start as a beta: remixes land in Suggestions for his approval, not on autopilot, until they hold his median.
