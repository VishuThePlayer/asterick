-- What the post card shows that was never stored. NULL means the page did not say.
ALTER TABLE posts ADD COLUMN author_name TEXT;
ALTER TABLE posts ADD COLUMN avatar_url TEXT;
ALTER TABLE posts ADD COLUMN verified INTEGER;

-- One step of work on one item, written when it happens.
CREATE TABLE work_steps (
    id          INTEGER PRIMARY KEY,
    trace_id    TEXT    NOT NULL,   -- 'reply:<post id>', 'story:<story id>' or 'draft:<draft id>'
    run         INTEGER NOT NULL,   -- one pass over the item: milliseconds since the epoch at its start
    round       INTEGER,            -- 1 to 3 inside a write round, NULL outside the rounds
    kind        TEXT    NOT NULL CHECK (kind IN ('read', 'vision', 'writer', 'checks', 'review', 'reader', 'action', 'pause')),
    state       TEXT    NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'ok', 'failed', 'skipped')),
    summary     TEXT    NOT NULL DEFAULT '',
    fail        TEXT,               -- the name of the check that failed
    lines       TEXT    NOT NULL DEFAULT '[]',   -- JSON [{ok, label, text}]: options, checks, descriptions
    fallbacks   TEXT    NOT NULL DEFAULT '[]',   -- JSON [text], appended by the router
    started_at  TEXT    NOT NULL,
    finished_at TEXT
);
CREATE INDEX work_steps_trace ON work_steps (trace_id, id);

-- Which step a model call served. Every attempt has a row already, with provider, model, key_env,
-- served_by, outcome, latency and tokens.
ALTER TABLE provider_calls ADD COLUMN step_id INTEGER;
CREATE INDEX provider_calls_step ON provider_calls (step_id);

-- Which writer step wrote an option, so a card shows the newest round's options.
ALTER TABLE reply_suggestions ADD COLUMN step_id INTEGER;

ALTER TABLE autopilot_log ADD COLUMN actor TEXT NOT NULL DEFAULT 'autopilot';  -- or 'you'
ALTER TABLE reply_candidates ADD COLUMN dismissed_why TEXT;
ALTER TABLE drafts ADD COLUMN held_at TEXT;
