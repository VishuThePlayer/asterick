-- The accounts the reply loop reads. 0015 created this table but nothing ever filled it, so it
-- is rebuilt with the statuses the loop needs instead of the unused `tier` column.
DROP TABLE niche_authors;
CREATE TABLE niche_authors (
    handle            TEXT PRIMARY KEY COLLATE NOCASE,
    -- active: read on the schedule (at most 5). candidate: waiting for a free slot.
    -- suggested: found by Asterick, read only after the user adds it.
    status            TEXT NOT NULL CHECK (status IN ('active', 'candidate', 'suggested', 'out_of_band', 'unreadable')),
    pinned            INTEGER NOT NULL DEFAULT 0,   -- 1: wins a slot over accounts that are not pinned
    profile_followers INTEGER,                      -- from the account's own page at its last read
    note              TEXT,                         -- why it is out of band, or why it was suggested
    added_at          TEXT NOT NULL,
    last_read_at      TEXT,
    next_read_at      TEXT,
    errors            INTEGER NOT NULL DEFAULT 0,   -- reads in a row that found nothing
    last_error        TEXT
);

-- Posts by watched accounts that are still young enough for a reply to be seen.
CREATE TABLE reply_candidates (
    post_id    TEXT PRIMARY KEY REFERENCES posts (id) ON DELETE CASCADE,
    found_at   TEXT NOT NULL,
    followers  INTEGER,
    views      INTEGER,
    replies    INTEGER,
    state      TEXT NOT NULL CHECK (state IN ('open', 'suggested', 'quoted', 'dismissed')),
    expires_at TEXT NOT NULL                        -- post time + 2 hours
);
CREATE INDEX reply_candidates_found ON reply_candidates (found_at);
