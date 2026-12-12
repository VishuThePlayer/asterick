# Posting like @ramxcodes, at a tenth of the volume (2026-12-12)

Read through Comma: 93 timeline posts (4 to 12 Dec), 60 search hits, 10 posts with replies. He has 11,300
followers.

## How he posts

- **Cadence.** About ten posts a day, roughly every two hours from 08:00 to 01:00 IST. The explainer video goes out
  daily at about 10:00 IST. Most text posts land at 0.8K to 2K views; the volume is his, not ours.
- **One fixed series.** "Today's engineering rabbit hole is Jitter" and nothing else: the video is the post
  (0.8K to 2.6K views; replies like "I genuinely like this series").
- **'>' lists people recognise themselves in.** His best post of the fortnight, 27K views and 225 replies:
  "Every portfolio on x / > dark mode / > bento grid / > "I build things for the web"", ending with an ask that
  has an easy answer ("drop your unique one").
- **Parallel three-liners.** "Cursor has the best UI / Claude Code has the best features / Codex has the fastest
  mode": 55 replies, because each line can be argued.
- **Build in public with before, after and goal.** "50-90 minute average video time dropped to <25 (goal 20 or
  less)", with a screenshot of his agent sidebar ("captain: speed lab round 7"). He names what failed too:
  "36 + 1 main opus 5.5 at medium just to edit reel … hell nah".
- **The follow-up under his own post.** He quotes his video with the making-of: a screenshot of the raw script
  draft beside the final draft, or "this video was also edited overnight and automatically scheduled by one of my
  agents".
- **Asking before making.** "Should I make a short video on it?"; the post-quantum video went out five hours
  after the question.
- **Story arc.** "3 weeks left in my Builder Arc / one product a month since October".
- **Replies.** Long, honest and with numbers, to anyone who asks how: "since i'm on $200 plan it hardly takes
  1% - 3% usage per reel". He admits faults ("I do feel SFX are a little loud") and asks for scores ("editing out
  of 10? voice out of 10?").
- **Tone and length.** Lower case, first person, mostly under 200 characters; long only when explaining his system.

**Do not copy:** the volume, the filler, the bait he admits to ("i think bait was successful"), the typos, or
"hopefully you guys love my slop".

## What Asterick should adopt

Vitthal's rule: no AI slop; a post may take time if it comes out better. So project posts become few and proven.

**Formats, own work only**

1. **Measured:** before, after and goal in his own numbers, with the screenshot that shows them.
2. **Making-of:** a reply under his own post a few hours later with the raw material (the failing run, the diff,
   the draft).
3. **The clip:** 10 to 30 s of the tool doing the thing, the text one line.
4. **Ask first:** one question about what to show next, with his own data point in it.
5. **One series** with a fixed first line, once Vider explainers exist.

**Quality rules (all pass/fail)**

- A screenshot or clip is required, and it must show the number or result the text states.
- At least one number from the story's facts, and before/after when both exist.
- The first line names the thing and the result; a stranger understands it without knowing Asterick.
- One story per post. No adjectives about his own work.
- The generic test: if the post could have been written without doing the work, it fails.
- Nothing invented, as now.

**A slower pipeline**

1. **Pick** (daily): a story needs a number *and* a visible result. Otherwise no story that day.
2. **Draft:** three rounds, not one. Round one writes four formats; a critique names the weakest line of each;
   round two rewrites the best two; round three only cuts.
3. **Critique pass:** the reviewer scores, plus one new score, `proof` (does the media prove the claim?).
4. **Rest:** the draft sits in Suggestions for at least 12 hours; a cold second read runs the next morning.
5. **Bar:** every score 8 or more, `proof` 8 or more, risk 2 or less, second reader clean.
6. **Post:** at most one own-work post a day and four a week, at one fixed slot. If nothing clears the bar,
   nothing is posted, and the Automation page says "nothing cleared the bar", not an error.
7. **After:** two hours later, offer the making-of reply for approval. Answer every "how" reply by hand.

## Files to change

- `crates/core/prompts/writer.md`: written for news reactions. Add an own-work section: the five formats, the
  before/after/goal shape, the generic test, no GIFs.
- `crates/core/prompts/reviewer.md`: add the `proof` score and say an own-work post without media scores 0.
- `crates/core/prompts/autopilot_post.md`: a fourth question, `generic`: could this have been written without
  doing the work?
- `crates/core/src/shiplog/pick.rs`: `strength` should need a number and a visible result (today "a visible
  result alone is enough").
- `crates/core/src/shiplog/make.rs`: `ship_brief` asks for before, after and goal; `media_for` returning none
  means no post.
- `crates/core/src/shiplog/shots.rs`: `capture_showing` is the proof check; `timing.rs`: one fixed slot.
- `crates/core/src/engine/pipeline.rs`: three rounds and the critique between them for own work; the bar at 8.
- `crates/core/src/autopilot/posts.rs` and `gate.rs`: the 12-hour rest, the own-work caps, media required, and
  `Tick::Idle("nothing cleared the bar")` as a normal day.
