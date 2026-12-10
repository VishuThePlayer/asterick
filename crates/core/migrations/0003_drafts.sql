-- Drafts move proposed -> approved -> posted, or proposed -> rejected. Only the user approves.
CREATE TABLE drafts (
    id          INTEGER PRIMARY KEY,
    text        TEXT NOT NULL,
    hook_type   TEXT,
    status      TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected', 'posted')),
    created_at  TEXT NOT NULL,
    approved_at TEXT,
    post_id     TEXT REFERENCES posts (id)
);
