-- Durable tasks: long actions that outlive the page that asked for them. A runner claims rows,
-- so a restart finds what was running and a second press finds the task already open.
CREATE TABLE tasks (
    id           INTEGER PRIMARY KEY,
    kind         TEXT    NOT NULL,              -- 'reply.suggest'
    title        TEXT    NOT NULL,              -- "Suggesting replies to @handle": the line the UI shows
    payload      TEXT    NOT NULL,              -- JSON, the handler's input
    owner        TEXT,                          -- 'candidate:<post id>' | 'story:<id>' | 'url:<status id>' | 'draft:<id>'
    dedupe_key   TEXT,
    lane         TEXT    NOT NULL CHECK (lane IN ('user', 'background')),
    pool         TEXT    NOT NULL CHECK (pool IN ('user', 'background', 'io')),
    state        TEXT    NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    progress     TEXT,                          -- one short line, set at stage boundaries
    result       TEXT,                          -- JSON, what the old response body carried
    error        TEXT,
    attempts     INTEGER NOT NULL DEFAULT 0,    -- counted when a worker claims the task
    max_attempts INTEGER NOT NULL DEFAULT 1,
    run_after    TEXT    NOT NULL,              -- now, or later after a backoff or a restart
    created_at   TEXT    NOT NULL,
    started_at   TEXT,
    finished_at  TEXT
);
-- Pressing twice runs once.
CREATE UNIQUE INDEX tasks_open ON tasks (dedupe_key)
    WHERE dedupe_key IS NOT NULL AND state IN ('queued', 'running');
CREATE INDEX tasks_due   ON tasks (pool, state, run_after);
CREATE INDEX tasks_owner ON tasks (owner, id);
