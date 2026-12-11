-- A reply sent from a suggestion has no draft, so an attempt may now belong to a parent post
-- instead. SQLite cannot relax NOT NULL or a CHECK in place: the tables are rebuilt.
CREATE TABLE post_attempts_new (
    id            INTEGER PRIMARY KEY,
    draft_id      INTEGER REFERENCES drafts (id),
    mode          TEXT    NOT NULL CHECK (mode IN ('post', 'reply', 'quote')),
    target_id     TEXT,              -- the X status replied to or quoted
    text          TEXT    NOT NULL,  -- exactly what the intent carried
    started_at    TEXT    NOT NULL,
    state         TEXT    NOT NULL CHECK (state IN ('watching', 'unseen', 'matched', 'manual', 'cancelled')),
    checks        INTEGER NOT NULL DEFAULT 0,
    next_check_at TEXT,              -- null once the schedule is used up
    last_check_at TEXT,
    last_error    TEXT,              -- 'signed_out' | 'bridge_down' | 'no_fast_path' | 'busy'
    candidate_id  TEXT REFERENCES posts (id),  -- a possible match waiting for a yes or no
    declined      TEXT,              -- space-separated ids of possible matches the user said no to
    post_id       TEXT REFERENCES posts (id),
    similarity    REAL,
    finished_at   TEXT,
    suggestion_id INTEGER REFERENCES reply_suggestions (id),  -- the option the user picked, when known
    CHECK (draft_id IS NOT NULL OR (mode = 'reply' AND target_id IS NOT NULL))
);
INSERT INTO post_attempts_new (id, draft_id, mode, target_id, text, started_at, state, checks,
                               next_check_at, last_check_at, last_error, candidate_id, declined,
                               post_id, similarity, finished_at)
SELECT id, draft_id, mode, target_id, text, started_at, state, checks, next_check_at,
       last_check_at, last_error, candidate_id, declined, post_id, similarity, finished_at
FROM post_attempts;
DROP TABLE post_attempts;
ALTER TABLE post_attempts_new RENAME TO post_attempts;
CREATE UNIQUE INDEX post_attempts_open ON post_attempts (draft_id)
    WHERE draft_id IS NOT NULL AND state IN ('watching', 'unseen');
-- One open reply attempt per parent post.
CREATE UNIQUE INDEX post_attempts_open_reply ON post_attempts (target_id)
    WHERE draft_id IS NULL AND state IN ('watching', 'unseen');

CREATE TABLE reply_candidates_new (
    post_id    TEXT PRIMARY KEY REFERENCES posts (id) ON DELETE CASCADE,
    found_at   TEXT NOT NULL,
    followers  INTEGER,
    views      INTEGER,
    replies    INTEGER,
    state      TEXT NOT NULL CHECK (state IN ('open', 'suggested', 'quoted', 'replied', 'dismissed')),
    expires_at TEXT NOT NULL                        -- post time + 2 hours
);
INSERT INTO reply_candidates_new SELECT post_id, found_at, followers, views, replies, state, expires_at
FROM reply_candidates;
DROP TABLE reply_candidates;
ALTER TABLE reply_candidates_new RENAME TO reply_candidates;
CREATE INDEX reply_candidates_found ON reply_candidates (found_at);
