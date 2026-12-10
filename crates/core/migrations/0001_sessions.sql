CREATE TABLE sessions (
    id         INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL
);

-- Append-only event log. The context sent to a model is rendered from it and never edits it.
CREATE TABLE messages (
    session_id INTEGER NOT NULL REFERENCES sessions (id),
    seq        INTEGER NOT NULL,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (session_id, seq)
);

CREATE TABLE usage (
    session_id        INTEGER NOT NULL REFERENCES sessions (id),
    prompt_tokens     INTEGER NOT NULL,
    completion_tokens INTEGER NOT NULL,
    recorded_at       TEXT    NOT NULL
);
