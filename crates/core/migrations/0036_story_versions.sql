-- A project story is planned before it is written, and every version written for it is kept with
-- its marks and the reasons given, so the Build in public tab can show them side by side.

-- The plan made before any version is written: what changed, why a stranger would care, the one
-- number, which picture, in plain words.
CREATE TABLE story_plans (
    story_id   INTEGER PRIMARY KEY REFERENCES stories (id) ON DELETE CASCADE,
    changed    TEXT NOT NULL DEFAULT '',
    why_care   TEXT NOT NULL DEFAULT '',
    number     TEXT NOT NULL DEFAULT '',
    picture    TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

-- One version of a story's post. `round` is the write round it came from, `slot` its place in
-- that round. `verdict`: `picked` is the strict editor's choice, `cleared` passed every check and
-- the bar but was not chosen, `failed` broke a rule, missed the bar or was turned down.
-- `chosen_by` marks the one version the story's draft carries: the editor's pick, or his own.
CREATE TABLE story_versions (
    id         INTEGER PRIMARY KEY,
    story_id   INTEGER NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
    round      INTEGER NOT NULL DEFAULT 1,
    slot       INTEGER NOT NULL DEFAULT 0,
    angle      TEXT NOT NULL DEFAULT '',
    format     TEXT NOT NULL DEFAULT '',
    text       TEXT NOT NULL,
    -- The text as first written, before the editor's edits or his own.
    written    TEXT NOT NULL,
    why        TEXT NOT NULL DEFAULT '',
    score      REAL,
    scores     TEXT,
    verdict    TEXT NOT NULL DEFAULT 'failed' CHECK (verdict IN ('picked', 'cleared', 'failed')),
    reason     TEXT NOT NULL DEFAULT '',
    chosen_by  TEXT CHECK (chosen_by IN ('editor', 'you')),
    -- The plan's call for this version: a picture only when the content needs one (a UI, a
    -- chart, a number on screen, terminal output, a before/after), and why. `picture` is the
    -- file found for it, when it needs one.
    needs_picture INTEGER NOT NULL DEFAULT 0,
    picture_why   TEXT NOT NULL DEFAULT '',
    picture       TEXT,
    edited     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX story_versions_story ON story_versions (story_id, round, slot);
