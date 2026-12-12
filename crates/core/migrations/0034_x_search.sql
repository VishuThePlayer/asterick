-- X search watch: saved queries, run on a schedule, whose fresh posts become reply candidates.
-- Migration number: 0033 is taken by feat/grok-advice (0033_grok_advice.sql), so this is 0034.
CREATE TABLE x_searches (
    id              INTEGER PRIMARY KEY,
    query           TEXT NOT NULL UNIQUE COLLATE NOCASE,   -- with X's own operators: "rust lang:en min_faves:20"
    every_minutes   INTEGER NOT NULL DEFAULT 20,
    paused          INTEGER NOT NULL DEFAULT 0,
    added_at        TEXT NOT NULL,
    last_run_at     TEXT,
    next_run_at     TEXT,
    level           INTEGER NOT NULL DEFAULT 0,            -- 0 is the normal pace; each level doubles the gap (at most 2)
    last_error      TEXT,
    runs            INTEGER NOT NULL DEFAULT 0,
    posts_found     INTEGER NOT NULL DEFAULT 0,
    candidates_made INTEGER NOT NULL DEFAULT 0
);

-- Authors Asterick never replies to or quotes, whatever finds their posts: a watched account, a
-- search, the home feed or a pasted link. `from_config` ones come from `[autopilot.replies]
-- skip_authors` in asterick.toml and come back at every start, so the page cannot remove them.
CREATE TABLE skipped_authors (
    handle      TEXT PRIMARY KEY COLLATE NOCASE,
    added_at    TEXT NOT NULL,
    from_config INTEGER NOT NULL DEFAULT 0
);

-- Where a post was first seen: 'profile' (a watched account), 'search' or 'feed' (his home timeline).
ALTER TABLE posts ADD COLUMN seen_via TEXT;

-- What a call to xAI's X Search tool fetched, which is what it is billed on.
ALTER TABLE provider_calls ADD COLUMN posts_fetched INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_calls ADD COLUMN profiles_fetched INTEGER NOT NULL DEFAULT 0;

-- The read ledger's purpose list never held 'home' (the feed reader's reads were refused by the
-- check and never recorded) and has no 'search'. SQLite cannot change a check, so the table is rebuilt.
CREATE TABLE x_reads_new (
    id       INTEGER PRIMARY KEY,
    at       TEXT NOT NULL,
    purpose  TEXT NOT NULL CHECK (purpose IN ('own', 'verify', 'reply_thread', 'news', 'reply_tier', 'chat', 'home', 'search')),
    by_user  INTEGER NOT NULL,
    url      TEXT NOT NULL,
    via      TEXT,
    posts    INTEGER NOT NULL DEFAULT 0,
    outcome  TEXT NOT NULL CHECK (outcome IN ('ok', 'wall', 'no_fast_path', 'busy', 'bridge_down', 'over_budget', 'error'))
);
INSERT INTO x_reads_new SELECT id, at, purpose, by_user, url, via, posts, outcome FROM x_reads;
DROP TABLE x_reads;
ALTER TABLE x_reads_new RENAME TO x_reads;
CREATE INDEX x_reads_at ON x_reads (at);
