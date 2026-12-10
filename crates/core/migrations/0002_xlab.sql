-- Posts are keyed by X status ID. Rows imported from text-only research use a synthetic
-- `r:<hash>` key and an approximate creation time (see `created_precision`).
CREATE TABLE posts (
    id                TEXT PRIMARY KEY,
    handle            TEXT    NOT NULL,
    created_at        TEXT,
    created_precision TEXT    NOT NULL CHECK (created_precision IN ('exact', 'hour', 'day', 'unknown')),
    text              TEXT    NOT NULL,
    media_type        TEXT,
    has_link          INTEGER NOT NULL,
    is_reply          INTEGER NOT NULL,
    is_repost         INTEGER NOT NULL,
    quoted_id         TEXT,
    source            TEXT    NOT NULL,
    first_seen_at     TEXT    NOT NULL
);

CREATE INDEX posts_handle ON posts (handle);

-- One row per post per read. Counts are null when X did not show them.
CREATE TABLE metric_snapshots (
    post_id      TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
    captured_at  TEXT NOT NULL,
    replies      INTEGER,
    reposts      INTEGER,
    likes        INTEGER,
    bookmarks    INTEGER,
    views        INTEGER,
    followers_at INTEGER
);

CREATE INDEX metric_snapshots_post ON metric_snapshots (post_id, captured_at);
