-- Voice corpus (docs/design/todo-x-growth-voice.md section 4): his own messages, kept so the
-- writers can see how he really talks. Only lines he sent. `context` is the short line of
-- someone else's that he was answering, kept only to show what he replied to.
CREATE TABLE voice_corpus (
    id       INTEGER PRIMARY KEY,
    source   TEXT NOT NULL CHECK (source IN ('x_post', 'x_reply', 'x_dm', 'linkedin', 'whatsapp')),
    -- x_public, x_dm, work or casual: kept apart so an X draft reads the X-like ones first.
    tone     TEXT NOT NULL,
    text     TEXT NOT NULL,
    context  TEXT,
    -- JSON: the same measures as a post (length, case, emoji, question, full stop).
    features TEXT NOT NULL,
    -- The X post id, for lines copied from his stored posts.
    origin   TEXT,
    added_at TEXT NOT NULL,
    UNIQUE (source, text)
);
CREATE INDEX voice_corpus_tone ON voice_corpus (tone, id);

-- One row per source: on or off, and what the last collection did.
CREATE TABLE voice_sources (
    source      TEXT PRIMARY KEY,
    enabled     INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    last_added  INTEGER,
    note        TEXT,
    -- The name he goes by in exports (WhatsApp, LinkedIn), or his X account id.
    own_name    TEXT
);
INSERT INTO voice_sources (source) VALUES ('x_post'), ('x_reply'), ('x_dm'), ('linkedin'), ('whatsapp');

-- A line he deleted is not collected again.
CREATE TABLE voice_deleted (
    source TEXT NOT NULL,
    hash   TEXT NOT NULL,
    PRIMARY KEY (source, hash)
);

-- A judge picking his real line against a draft line: how close to chance it got.
CREATE TABLE voice_checks (
    id      INTEGER PRIMARY KEY,
    at      TEXT NOT NULL,
    tone    TEXT NOT NULL,
    pairs   INTEGER NOT NULL,
    correct INTEGER NOT NULL,
    note    TEXT
);

-- Files already read from the imports folder, by name, size and time.
CREATE TABLE voice_imports (
    key   TEXT PRIMARY KEY,
    at    TEXT NOT NULL,
    added INTEGER NOT NULL
);
