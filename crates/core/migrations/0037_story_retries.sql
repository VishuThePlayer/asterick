-- He can retry a story: say why the post fell short, and the plan and every version are written
-- again with his note as the top-priority instruction. Each retry is kept with its reason, the
-- plan it made and, when the story was already scheduled on X, which scheduled post is still
-- waiting there (the retry never touches X).
CREATE TABLE story_retries (
    id          INTEGER PRIMARY KEY,
    story_id    INTEGER NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
    round       INTEGER NOT NULL,
    reason      TEXT NOT NULL,
    -- The plan before this retry, as JSON, and the one it made.
    prior_plan  TEXT,
    plan        TEXT,
    -- The scheduled post left on X, by autopilot log row, and the time it goes out.
    held_log    INTEGER,
    held_for    TEXT,
    -- Why nothing came of it, when nothing did.
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    finished_at TEXT
);
CREATE INDEX story_retries_story ON story_retries (story_id, round);

-- Which retry a version came from; 0 is the first writing.
ALTER TABLE story_versions ADD COLUMN retry INTEGER NOT NULL DEFAULT 0;

-- What the project is, in plain words, when the plan had to introduce it.
ALTER TABLE story_plans ADD COLUMN intro TEXT NOT NULL DEFAULT '';

-- How the post stands to a reader who knows nothing: `account` is the intro of the account
-- itself, `project` the first post about a project, `normal` every later one.
ALTER TABLE story_plans ADD COLUMN mode TEXT NOT NULL DEFAULT 'normal';

-- What he changed or chose on a project story, for the learner: `edit` is a version he reworded
-- (before and after), `prefer` a version he chose over the editor's pick (the pick is `before`).
CREATE TABLE story_signals (
    id         INTEGER PRIMARY KEY,
    story_id   INTEGER NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('edit', 'prefer')),
    before     TEXT NOT NULL,
    after      TEXT NOT NULL,
    created_at TEXT NOT NULL
);
