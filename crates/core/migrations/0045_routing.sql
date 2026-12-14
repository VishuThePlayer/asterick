-- Routes the owner changed in the app. A job with no row uses asterick.toml, then the code default.
CREATE TABLE route_overrides (
    task TEXT PRIMARY KEY,      -- Purpose::as_str
    steps TEXT NOT NULL         -- JSON array of route steps, in order
);

-- Switches that apply to every route. 'local_off' = '1' leaves the local model out everywhere.
CREATE TABLE routing_flags (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Every change, never edited: the backup and the undo source.
CREATE TABLE route_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    source TEXT NOT NULL,       -- manual | reset | undo:<id> | preset:<id> | suggestion:<kind>
                                -- | local-off | local-on | boot-drop
    note TEXT,
    before TEXT NOT NULL,       -- JSON { "overrides": { task: [step] }, "local_off": bool }
    after TEXT NOT NULL
);

-- Measured scores only. A model with no row is unmeasured.
CREATE TABLE model_scores (
    step TEXT NOT NULL,
    kind TEXT NOT NULL,         -- the work measured: reply, post, judge
    score REAL NOT NULL,
    drafts INTEGER,             -- how many drafts the mean is over, when recorded
    measured_on TEXT NOT NULL,  -- YYYY-MM-DD
    source TEXT NOT NULL,
    PRIMARY KEY (step, kind, measured_on)
);
