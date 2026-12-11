# Research: learning from X data (Sonnet, 2026-12-11)

Sourced research for the "learn from trending posts" engine. Facts are separated from opinion; links were opened by the researcher.

## Verified

- **2026 For You ranker** — [xai-org/x-algorithm](https://github.com/xai-org/x-algorithm) (Apache-2.0, Jan 2026): Phoenix transformer predicts per-action probabilities, score = Σ weight × P(action). Candidates: in-network (Thunder) + out-of-network (Phoenix retrieval, SimClusters, popular). Pre-scoring filters: 48 h age, duplicates, seen, muted keywords. Author-diversity decay 0.5 per extra post by the same author (floor 0.25). Out-of-network factor 0.75. New-author boost for low-impression authors.
- **Weights published 2026-08-13** (`home-mixer/params/param.rs`, via [ppc.land](https://ppc.land/x-gives-copy-link-shares-a-feed-weight-of-20-against-0-5-for-likes/)): copy-link share 20 · reply 5 · quote 5 · DM share 5 · follow author 4 · repost 1 · like 0.5 · click 0.4 · dwell/photo expand ~0.05 · not interested −43 · block −31 · mute −59 · report −234. Mutual-follow reply boost 15. Weights apply to predicted probabilities, not counts; defaults can change.
- **2023 heavy ranker** (older model, do not mix): like 0.5, repost 1, reply 13.5, profile click 12, reply engaged by author 75.
- **ToS**: X developer guidelines prohibit scraping and non-API automation ([guidelines](https://docs.x.com/developer-guidelines)). Reading logged-in pages automatically is a real, unquantified account risk.
- **HN Algolia API** is free (`/search_by_date`, `numericFilters=created_at_i>…,points>…`, `tags=front_page`); velocity needs our own snapshots.

## Practitioner opinion (unverified)

Replying with substance to accounts 2–10× larger in the niche beats original posts at the 28-follower stage; early engagement in the first hours decides expansion; niche focus matters; pods and bait are risky.

## Implications (researcher's inference)

1. Optimise for copy-link shares, DM shares, quotes and answerable replies; likes are near worthless; bait is punished (mute/not-interested).
2. Space posts (author-diversity decay); first-hours velocity matters (48 h window).
3. Reply-first mode on fresh (< 2 h) posts from accounts 2–10× larger.
4. Niche corpus via profile fast path; velocity = views/hour between snapshots; same-author top-vs-median contrasts → compact playbook lines, never pasted posts.
5. Prediction-vs-actual tracking per format (rank-based; samples are tiny).
6. Trend detection: snapshot HN/RSS/niche accounts every 30–60 min, velocity + z-score vs baseline, a topic on ≥ 2 sources within 6 h, < 12 h old.
7. A small separate embedding model on CPU (nomic-embed-text-v1.5, bge-small, EmbeddingGemma, Qwen3-Embedding-0.6B — unbenchmarked) for retrieval and near-duplicate checks (cosine > ~0.85 = too close).

## Data sources (access untested except profiles)

| Source | Likely access | Value |
|---|---|---|
| Niche account profile | fast path, 4–6 posts | best: same-author contrast, cheap velocity |
| Search `min_faves:200 filter:media lang:en since:` | tab | the niche's best posts |
| Lists | probably tab | curated niche timeline |
| Explore / trending | tab | weak for dev niche |
| For You / Following | tab | personalised; use Following only |
| A post's replies | tab | sparingly |

Suggested budget: 40–60 reads a day at the 30 s cap (~20 niche profiles rotating over ~60 accounts, ~6 search/list reads, 10–20 velocity re-reads, own posts).

## Pitfalls

ToS risk (user decides); copying (learn structure, near-duplicate check); bait; survivorship (big accounts' audiences); format collapse from learning on own output (cap per format, hold-out); tiny samples; personalised feeds are not a niche sample.
