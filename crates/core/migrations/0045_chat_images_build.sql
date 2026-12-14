-- Pictures drawn in a chat. The files live under <data>/chat-images/<session>/; only ids, sizes and
-- the prompt are kept here, never the bytes.
CREATE TABLE chat_images (
    id          TEXT    PRIMARY KEY,
    session_id  INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    -- The generate_image call it came from; empty for a picture inside an answer.
    call_id     TEXT    NOT NULL DEFAULT '',
    -- The file's name inside the session's folder.
    path        TEXT    NOT NULL,
    mime        TEXT    NOT NULL,
    width       INTEGER NOT NULL,
    height      INTEGER NOT NULL,
    bytes       INTEGER NOT NULL,
    prompt      TEXT    NOT NULL,
    aspect      TEXT    NOT NULL DEFAULT '',
    model       TEXT    NOT NULL DEFAULT '',
    -- The picture this one edits or varies.
    parent_id   TEXT,
    source      TEXT    NOT NULL CHECK (source IN ('tool', 'chip', 'answer')),
    -- From the request to the saved file, for "usually about 40 s".
    took_ms     INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL
);
CREATE INDEX chat_images_session ON chat_images (session_id);
-- What a chat builds with: auto, artifact (complete files to look at and save) or files (tools).
ALTER TABLE sessions ADD COLUMN build TEXT NOT NULL DEFAULT 'auto';
