-- Every decision the user makes on a draft: the raw material the learning loop works from.
CREATE TABLE draft_events (
    id            INTEGER PRIMARY KEY,
    draft_id      INTEGER NOT NULL REFERENCES drafts (id),
    kind          TEXT    NOT NULL CHECK (kind IN ('approved', 'edited', 'rejected', 'posted')),
    original_text TEXT    NOT NULL,
    final_text    TEXT,
    reason        TEXT,
    created_at    TEXT    NOT NULL
);

-- Learned rules. 'style' rules shape the voice; 'lessons' come from post performance.
CREATE TABLE rules (
    id           INTEGER PRIMARY KEY,
    file         TEXT NOT NULL CHECK (file IN ('style', 'lessons')),
    text         TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'retired')),
    origin       TEXT NOT NULL CHECK (origin IN ('user', 'review', 'stats')),
    activated_at TEXT,
    updated_at   TEXT NOT NULL
);

CREATE TABLE rule_evidence (
    rule_id  INTEGER NOT NULL REFERENCES rules (id) ON DELETE CASCADE,
    event_id INTEGER NOT NULL REFERENCES draft_events (id),
    PRIMARY KEY (rule_id, event_id)
);
