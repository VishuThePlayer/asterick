-- What the user is building. Asterick reads a repo's commit subjects only when `read_repo` is
-- on, and may turn them into a post only when `may_post` is on.
CREATE TABLE projects (
    id           INTEGER PRIMARY KEY,
    name         TEXT NOT NULL UNIQUE COLLATE NOCASE,   -- the public name
    summary      TEXT NOT NULL DEFAULT '',              -- one line, the user's words
    link         TEXT,                                  -- public URL, optional
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'done')),
    repo_path    TEXT UNIQUE,                           -- local; never sent to the model
    read_repo    INTEGER NOT NULL DEFAULT 1,
    may_post     INTEGER NOT NULL DEFAULT 0,
    last_read_at TEXT,
    -- Commits left out because their subject held a never-mention term.
    dropped      INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL
);

-- The "Now building" line, newest last. Empty text clears it.
CREATE TABLE build_notes (
    id         INTEGER PRIMARY KEY,
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- Subjects are stored scrubbed. File names, bodies and diffs are never stored.
CREATE TABLE project_commits (
    id           INTEGER PRIMARY KEY,
    project_id   INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    hash         TEXT NOT NULL,                         -- 12 characters
    committed_at TEXT NOT NULL,
    subject      TEXT NOT NULL,
    areas        TEXT NOT NULL,                         -- JSON array of top-two-segment folders
    added        INTEGER NOT NULL,
    removed      INTEGER NOT NULL,
    UNIQUE (project_id, hash)
);
CREATE INDEX project_commits_day ON project_commits (project_id, committed_at);

-- Terms that never appear in a post or a tool answer.
CREATE TABLE never_mention (
    id   INTEGER PRIMARY KEY,
    term TEXT NOT NULL UNIQUE COLLATE NOCASE,
    note TEXT NOT NULL DEFAULT ''
);

-- The build-in-public backlog (content/build-in-public/backlog.json): one row per episode that
-- has been drafted or that the user says is already posted.
CREATE TABLE backlog_episodes (
    seq      INTEGER PRIMARY KEY,
    story_id INTEGER REFERENCES stories (id),
    posted   INTEGER NOT NULL DEFAULT 0
);

-- Every attempt to draft an episode, which is what the daily schedule counts.
CREATE TABLE backlog_runs (
    id         INTEGER PRIMARY KEY,
    seq        INTEGER NOT NULL,
    started_at TEXT NOT NULL
);
CREATE INDEX backlog_runs_started ON backlog_runs (started_at);

-- The repos the user chose to read and post about on 2026-12-11.
INSERT INTO projects (name, summary, status, repo_path, read_repo, may_post, created_at)
VALUES
    ('Asterick', 'A local AI workbench that drafts X posts and fills job applications.', 'active',
     'C:\coding\asterick', 1, 1, '2026-12-11T00:00:00Z'),
    ('Portfolio', 'My personal site: a static Next.js app with a small Cloudflare Worker API.', 'active',
     'C:\coding\portfolio', 1, 1, '2026-12-11T00:00:00Z');
