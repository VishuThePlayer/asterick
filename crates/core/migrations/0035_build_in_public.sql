-- Build in public replanned: projects sync from GitHub, the fixed episode list is retired (its
-- tables stay for history), and Claude's reasoning is kept per draft and per story.

-- A project that came from a GitHub repo. `github_repo` is `owner/name`.
ALTER TABLE projects ADD COLUMN github_repo TEXT;
ALTER TABLE projects ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN pushed_at TEXT;
ALTER TABLE projects ADD COLUMN language TEXT;
ALTER TABLE projects ADD COLUMN synced_at TEXT;
CREATE UNIQUE INDEX projects_github_repo ON projects (github_repo COLLATE NOCASE)
    WHERE github_repo IS NOT NULL;

-- What the writer and the editor said about a draft, in plain words.
ALTER TABLE drafts ADD COLUMN reasoning TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN editor_reasoning TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN editor_critique TEXT NOT NULL DEFAULT '';

-- Which project a made story is about, and why it was picked and what it left out.
ALTER TABLE made_stories ADD COLUMN project TEXT;
ALTER TABLE made_stories ADD COLUMN thinking TEXT NOT NULL DEFAULT '';

-- Every decision of the strict editor on a story: a pick (its draft keeps the critique) or a
-- rejection of every candidate, which leaves no draft to carry the reasons.
CREATE TABLE story_verdicts (
    id         INTEGER PRIMARY KEY,
    story_id   INTEGER NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
    outcome    TEXT NOT NULL CHECK (outcome IN ('picked', 'rejected')),
    reasoning  TEXT NOT NULL DEFAULT '',
    detail     TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX story_verdicts_story ON story_verdicts (story_id, id);
