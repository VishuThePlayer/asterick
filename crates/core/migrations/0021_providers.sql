-- Which provider served each model call: the usage tracker and the rate limits both read it.
-- One row per call that reached a provider, written when the call returns; tokens follow when
-- the stream ends.
CREATE TABLE provider_calls (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    task TEXT NOT NULL,
    -- ok, rate_limited, server_error, timeout, down or error
    outcome TEXT NOT NULL,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX provider_calls_model_at ON provider_calls (provider, model, at);
CREATE INDEX provider_calls_at ON provider_calls (at);

-- What a vision model said about a picture, so a post is described once.
CREATE TABLE image_notes (
    url TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    model TEXT NOT NULL,
    described_at TEXT NOT NULL
);

-- What a post shows that its text does not: pictures (a JSON array of image URLs) and the post it
-- quotes, with that post's own text and pictures.
ALTER TABLE posts ADD COLUMN images TEXT NOT NULL DEFAULT '[]';
ALTER TABLE posts ADD COLUMN quoted_handle TEXT;
ALTER TABLE posts ADD COLUMN quoted_text TEXT;
ALTER TABLE posts ADD COLUMN quoted_images TEXT NOT NULL DEFAULT '[]';
