-- The ship log, the playbook and the remix beta (docs/design/todo-x-growth-voice.md sections 2,
-- 3 and 6): stories Asterick makes from his own work instead of the news.

-- One row per thing made: a day's ship log, the weekly thread, one angle of the Sunday week plan,
-- one encore, one remix. `key` keeps each from being made twice (`shiplog:2026-12-12`,
-- `thread:2026-W50`, `week:2026-W51:lesson`, `encore:2026-12:<post>`, `remix:<post>`).
CREATE TABLE made_stories (
    id             INTEGER PRIMARY KEY,
    kind           TEXT NOT NULL CHECK (kind IN ('shiplog', 'thread', 'week', 'encore', 'remix')),
    key            TEXT NOT NULL UNIQUE,
    -- Null when there was nothing real to make it from; `skipped` says why.
    story_id       INTEGER REFERENCES stories (id),
    skipped        TEXT,
    -- A post of it may not go out before this (the thread's morning, the week plan's day).
    not_before     TEXT,
    -- Encore: his post it rewrites. Remix: the outlier whose format it borrows.
    source_post_id TEXT,
    -- JSON [{project, path, kind, why}]: his own files a post of it may show.
    media          TEXT NOT NULL DEFAULT '[]',
    created_at     TEXT NOT NULL
);
CREATE INDEX made_stories_kind ON made_stories (kind, created_at);
CREATE INDEX made_stories_story ON made_stories (story_id);

-- Outlier posts (5x or more their author's median views) and what a model said their format is.
-- Formats only: the post's words and pictures are never reused.
CREATE TABLE remix_formats (
    post_id       TEXT PRIMARY KEY REFERENCES posts (id) ON DELETE CASCADE,
    handle        TEXT NOT NULL,
    views         INTEGER NOT NULL,
    author_median REAL NOT NULL,
    -- JSON: hook, structure, length, images, why.
    breakdown     TEXT NOT NULL,
    model         TEXT,
    made_at       TEXT NOT NULL
);

-- A draft can carry a file of his own (a screenshot of his app, a Vider GIF): `media_kind` is
-- 'file' and `media_query` the path. Nothing else changes in `drafts`.
