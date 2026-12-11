# X Manager: Fable's advice (2026-12-12)

Fable read the viral playbook, the scanner doc (as data only), Parker's article, the densancar post, the user's numbers, and X's ranking code at github.com/xai-org/x-algorithm commit b69f594 (README, `home-mixer/params/param.rs`, `home-mixer/scorers/author_cold_start.rs`, `docs/BIDIRECTIONAL_BOOST_CHANGE.md`). Nothing was built.

## What X's code actually says
- Weights hold: copy-link 20, DM share 5, reply 5, quote 5, follow 4, like 0.708, open link 0.2; report -234, mute -58.8, not interested -55.72, block -31.2. Repost is only 1.0, generic share 2.118. They multiply predicted probabilities.
- The mutual-follow +15 lifts his **original** posts in his mutuals' feeds. Replies and reposts are excluded, so "reply under mutuals for weight 20" (playbook item 6) is a misreading.
- New-author boost: originals only, at most one post per request to about rank 15, behind a flag and experiment arms.
- For You removes replies from accounts the viewer does not follow, and decays each further post by the same author. His reply views come from the parent's thread page.
- Not verified: the PROMOTES_* / NEGATIVE_SENTIMENT labels.

## Ranked changes
1. Reply targets by velocity and earliness: views per minute divided by the author's median, young posts, few replies (`pick()` in `autopilot/replies.rs` takes the most-viewed post under 60 min).
2. Read faster: 38 reads a day over 16 accounts reads each about twice a day. Try one read of an X List page, or focus on the 5 accounts where his replies did best, at their posting hours (`engine/authors.rs`).
3. Originals autopilot becomes "research + a draft he rewrites". Nothing in `autopilot/` reads the learner-v2 section 5 gate; wire it into `blocked()` in `autopilot/posts.rs`.
4. A "what is happening now" card: heat from X posts Comma already reads; source, three facts, one format; he writes.
5. Build mutuals on purpose: list small niche accounts (200 to 5k) who answered him or he replied to twice, with a follow prompt (his press).
6. First-hour follow-up on his own posts.
7. Format library, last.

## Replies
- Two tiers: reach (100k+ accounts, posts under 15 to 20 min, high velocity) and relationship (500 to 20k followers in his niche).
- Volume: 8 to 10 a day in total, at most 2 an hour, 1 per author per day, 3 per author per week, varied gaps. 48 a day from a 28-follower account reads as a bot.
- Autopilot sends only relationship-tier `experience` or `question` replies, at most 4 a day. Reach-tier targets go to him as a push with a draft.
- Measure reply views / parent views and follows per reply; stop replying where it stays near zero.

## Originals
- Autopilot should post nothing model-written today (median 4 views; same-author decay; mutes cost a lot at 28 followers).
- Keep scheduling for posts he wrote or approved, one a day at his best hour.

## Learner
- Stop the voice A/B. Report edit distance, approve-without-edit rate, and settled views as a percentile of his own; do not gate on them yet.
- The reviewer scores 17% because its rubric rewards source specificity and grounding, and his real posts are personal reactions with facts not in the source. Replace it with a pairwise "which would he post / which gets more views", calibrated on his top vs bottom quartile; keep grounding and risk as separate pass/fail checks. Test that it ranks his own top posts over his bottom ones first.

## Take, adapt, drop
- Take: outlier as a multiple of the author's median, median as headline, copy guard, formats not words, AI researches and he writes, bait list.
- Adapt: scanner velocity for reply targets without its 1,000-view floor; spike alerts become the first-hour follow-up; hour heatmap after about 30 posts.
- Drop: the scanner's X API search, the repost-booster check, charts, a hook rule from Parker's list (his best post fits none), and "consistency" as three model posts a day. The densancar post is a short-video guide promoting Virlo; nothing beyond the outlier rule.
