# Finding: the user's own posts far outperform Asterick's (2026-12-12)

Data comes from `posts` and `metric_snapshots`. "Asterick drafts" means posts linked from `drafts.post_id`.

| Source | n | Median views | Mean | Max |
|---|---|---|---|---|
| User originals | 31 | 68 | 216 | 2,788 ("Google dropped a banger 🔥 and then just forgot about it.") |
| User replies | 19 | 58 | 756 | 12,180 (a reply on @xQc_dailyy) |
| Asterick drafts | 7 | 4 | 10 | 27 |

Caveat: 5 of the 7 Asterick posts are under a day old, and snapshots are taken only every 6 h. The two that are 3 days old still got only 27 and 22 views.

## What differs
- **Timeliness.** The user's hits are reactive and emotional takes on something happening now. Asterick's are generic dev memes and takes, the same templates many accounts post.
- **Voice.** The user writes personally and directly, capitalises, and uses emoji. Asterick's house rules ban emoji and push a lowercase meme style, so the user's best post would fail them.
- **Topic source.** The user posts about what he saw (AI tools, modding, viral moments). Asterick uses news feeds that everyone else covers.
- **Learning signal.** The learner learned from decisions on Asterick's own drafts, not from the user's own high-performing writing.

## Decisions for the learner redesign and autopilot
1. The user's hand-written posts are the gold standard: writer exemplars and the top-vs-median contrast.
2. House rules come from his data, not fixed bans. Re-test the emoji, capitalisation and length rules against his results.
3. Favour reactive, timely takes over meme templates.
4. Autopilot stays suggest-only until Asterick drafts reach at least the user's median views (68) over a meaningful sample.
