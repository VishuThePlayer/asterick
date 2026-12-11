-- One row per press of Post. A draft has at most one open attempt.
CREATE TABLE post_attempts (
    id            INTEGER PRIMARY KEY,
    draft_id      INTEGER NOT NULL REFERENCES drafts (id),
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
    finished_at   TEXT
);
CREATE UNIQUE INDEX post_attempts_open ON post_attempts (draft_id) WHERE state IN ('watching', 'unseen');

ALTER TABLE drafts ADD COLUMN posted_at TEXT;
-- Why a draft left the queue without a decision. 0011's expiry becomes 'stale'.
ALTER TABLE drafts ADD COLUMN closed_reason TEXT;
UPDATE drafts SET closed_reason = 'stale' WHERE expired_at IS NOT NULL;
-- One post confirms one draft.
CREATE UNIQUE INDEX drafts_post ON drafts (post_id) WHERE post_id IS NOT NULL;
