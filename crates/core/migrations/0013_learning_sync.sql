-- Small user choices that must survive a restart, such as how often to learn.
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- One row per learning run, automatic or manual. `learning_runs` stays the review cursor.
CREATE TABLE learning_syncs (
    id             INTEGER PRIMARY KEY,
    trigger        TEXT    NOT NULL,
    started_at     TEXT    NOT NULL,
    finished_at    TEXT,
    outcome        TEXT,
    reviewed       INTEGER NOT NULL DEFAULT 0,
    pending        INTEGER NOT NULL DEFAULT 0,
    rules_added    INTEGER NOT NULL DEFAULT 0,
    rules_promoted INTEGER NOT NULL DEFAULT 0,
    rules_retired  INTEGER NOT NULL DEFAULT 0,
    stats_active   INTEGER NOT NULL DEFAULT 0,
    error          TEXT
);
