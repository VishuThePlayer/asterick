-- Every X read Asterick makes: the budget, the UI meter and the audit trail.
CREATE TABLE x_reads (
    id       INTEGER PRIMARY KEY,
    at       TEXT NOT NULL,
    purpose  TEXT NOT NULL CHECK (purpose IN ('own', 'verify', 'reply_thread', 'news', 'reply_tier', 'chat')),
    by_user  INTEGER NOT NULL,                   -- 1: the user pressed something
    url      TEXT NOT NULL,
    via      TEXT,                               -- 'html' | 'page' | null on failure
    posts    INTEGER NOT NULL DEFAULT 0,
    outcome  TEXT NOT NULL CHECK (outcome IN ('ok', 'wall', 'no_fast_path', 'busy', 'bridge_down', 'over_budget', 'error'))
);
CREATE INDEX x_reads_at ON x_reads (at);

-- Accounts the user pins for the reply loop. Nothing reads or fills it yet.
CREATE TABLE niche_authors (
    handle        TEXT PRIMARY KEY COLLATE NOCASE,
    tier          TEXT NOT NULL CHECK (tier IN ('reply', 'candidate', 'muted')),
    followers     INTEGER,
    followers_at  TEXT,
    added_at      TEXT NOT NULL,
    last_read_at  TEXT,
    next_read_at  TEXT,
    last_error    TEXT
);

-- The reviewer's scores as JSON; `score` keeps only the total.
ALTER TABLE drafts ADD COLUMN scores TEXT;
