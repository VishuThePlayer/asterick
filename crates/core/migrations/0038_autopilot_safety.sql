-- Autopilot safety layer (docs/design/x-pipeline-plan-fable-review.md, a.2). Additive only: the
-- previous binary still opens a database that has this applied.
--
-- Auto-replies are sent only under a post whose account or search is flagged here. Anything else can
-- only become a draft that waits for his Send. The defaults come from the accounts watched on
-- 2026-12-12: the 14 between 6,000 and 250,000 followers that read as AI and dev are on; sama,
-- OpenAI, AnthropicAI, Kalshi, WatcherGuru, Ledger, DiscussingFilm, xQc, xQc_dailyy, NakavtKO and
-- the crypto search are off, and so is every account found later until he switches it on.
ALTER TABLE niche_authors ADD COLUMN auto_reply INTEGER NOT NULL DEFAULT 0;
ALTER TABLE x_searches ADD COLUMN auto_reply INTEGER NOT NULL DEFAULT 0;
-- The search that first found a candidate, so its flag can be read when the reply is sent.
ALTER TABLE reply_candidates ADD COLUMN via_search INTEGER;

UPDATE niche_authors SET auto_reply = 1 WHERE handle IN (
    'sahill_og', 'TheZachMueller', 'xenovacom', 'Prince_Canuma', 'cocktailpeanut', 'awnihannun',
    'ivanfioravanti', 'alexocheema', 'theankurtyagi', '_avichawla', 'TheAhmadOsman', 'UberEng',
    'Saboo_Shubham_', 'tom_doerr'
);
UPDATE x_searches SET auto_reply = 1 WHERE query IN (
    'local llm min_faves:20 lang:en',
    'ollama OR llama.cpp OR mlx min_faves:15 lang:en',
    'claude code min_faves:30 lang:en',
    'ai agents min_faves:50 lang:en',
    'rust lang:en min_faves:20'
);
