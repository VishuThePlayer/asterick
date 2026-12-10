-- Replies learn from their context: which post they answered, and which suggestion they came from.
ALTER TABLE posts ADD COLUMN reply_to_id TEXT;
ALTER TABLE posts ADD COLUMN reply_to_handle TEXT;

CREATE TABLE reply_suggestions (
    id         INTEGER PRIMARY KEY,
    parent_id  TEXT    NOT NULL,
    kind       TEXT    NOT NULL,
    text       TEXT    NOT NULL,
    post_id    TEXT REFERENCES posts (id),
    created_at TEXT    NOT NULL
);

CREATE INDEX reply_suggestions_parent ON reply_suggestions (parent_id);
