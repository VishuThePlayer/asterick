-- Autopilot: what it scheduled on X and replied to on its own, why it was allowed to, and how
-- each item turned out. The learner reads the outcomes; the X Manager shows them as the
-- "Autopilot log". A row is one decision about one draft (posts) or one fresh post (replies).
CREATE TABLE autopilot_log (
    id            INTEGER PRIMARY KEY,
    channel       TEXT    NOT NULL CHECK (channel IN ('posts', 'replies')),
    draft_id      INTEGER REFERENCES drafts (id),
    story_id      INTEGER,
    parent_id     TEXT,              -- replies: the post answered
    parent_handle TEXT,
    text          TEXT    NOT NULL,
    mode          TEXT    NOT NULL CHECK (mode IN ('post', 'quote', 'reply')),
    score         REAL,
    checks        TEXT    NOT NULL,  -- JSON: [{name, passed, detail}], what was checked and the answer
    -- scheduling / sending: the press is under way; scheduled / sent: X accepted it;
    -- posted: found on X; missing: not on X after its time (deleted or cancelled from the scheduled
    -- list); unverified: a reply that never turned up; failed: the press did not work;
    -- skipped: it failed a check, so it was only suggested.
    status        TEXT    NOT NULL CHECK (status IN ('scheduling', 'scheduled', 'sending', 'sent', 'posted',
                                                     'missing', 'unverified', 'failed', 'skipped')),
    detail        TEXT,
    scheduled_for TEXT,
    acted_at      TEXT    NOT NULL,
    post_id       TEXT,              -- the post on X once it is found
    views_2h      INTEGER,
    views_24h     INTEGER,
    finished_at   TEXT
);
CREATE INDEX autopilot_log_channel ON autopilot_log (channel, acted_at);
CREATE INDEX autopilot_log_draft ON autopilot_log (draft_id);
CREATE INDEX autopilot_log_parent ON autopilot_log (parent_id);
