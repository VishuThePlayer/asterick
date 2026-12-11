-- Learner v2, phase 1 (docs/design/learner-v2.md). His hand-written posts become the gold
-- standard: code measures each one, the writer is shown the best of them, and every decision is
-- reflected on at once. SQLite cannot widen a CHECK in place, so `rules`, `rule_evidence` and
-- `draft_events` are rebuilt, children first and parents last, with every row kept.

-- A post of his that no draft or suggestion of Asterick's led to, with what code measured.
CREATE TABLE own_post_features (
    post_id       TEXT PRIMARY KEY REFERENCES posts (id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('original', 'quote', 'reply')),
    -- The highest snapshot once the post is 48 hours old; null before.
    settled_views INTEGER,
    -- Percentile (0-100) of settled_views within its kind over the last 12 months.
    pct           REAL,
    -- JSON: emoji, capital, chars, lines, question, first_person, full_stop, media.
    features      TEXT NOT NULL,
    topic         TEXT NOT NULL CHECK (topic IN
                      ('ai_tools', 'modding_gaming', 'viral', 'dev_career', 'build', 'other')),
    -- 1 when the post is in the frozen eval set.
    eval_case     INTEGER NOT NULL DEFAULT 0,
    computed_at   TEXT NOT NULL
);
CREATE INDEX own_post_features_kind ON own_post_features (kind, pct);

-- The bounded text that says how he writes. A candidate goes live only by winning the eval.
CREATE TABLE voice_profiles (
    id         INTEGER PRIMARY KEY,
    text       TEXT NOT NULL,
    built_from INTEGER NOT NULL,
    built_at   TEXT NOT NULL,
    status     TEXT NOT NULL CHECK (status IN ('candidate', 'live', 'archived')),
    eval_run   INTEGER
);

CREATE TABLE draft_events_new (
    id             INTEGER PRIMARY KEY,
    draft_id       INTEGER REFERENCES drafts (id),
    kind           TEXT NOT NULL CHECK (kind IN
                       ('approved', 'edited', 'rejected', 'posted', 'reply_edited', 'wrote_own',
                        'cancelled')),
    original_text  TEXT NOT NULL,
    final_text     TEXT,
    reason         TEXT,
    -- The post a reply or quote answers, and his own post, for wrote_own and reply_edited.
    target_post_id TEXT,
    post_id        TEXT REFERENCES posts (id),
    suggestion_id  INTEGER REFERENCES reply_suggestions (id),
    -- When the micro-reflection read it; decisions from before it existed are marked read.
    reflected_at   TEXT,
    created_at     TEXT NOT NULL,
    CHECK (draft_id IS NOT NULL OR suggestion_id IS NOT NULL)
);
INSERT INTO draft_events_new (id, draft_id, kind, original_text, final_text, reason, reflected_at,
                              created_at)
SELECT id, draft_id, kind, original_text, final_text, reason, created_at, created_at
FROM draft_events;
CREATE UNIQUE INDEX draft_events_own_post ON draft_events_new (post_id, kind)
    WHERE post_id IS NOT NULL;

CREATE TABLE rules_new (
    id                INTEGER PRIMARY KEY,
    file              TEXT NOT NULL CHECK (file IN ('style', 'lessons', 'house')),
    text              TEXT NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'archived')),
    origin            TEXT NOT NULL CHECK (origin IN ('user', 'edit', 'own_posts', 'stats')),
    -- One of voice, opener, ending, length, format, context, topic, media.
    about             TEXT,
    -- A scoped rule is shown only to drafts of this kind, format and topic.
    scope_kind        TEXT,
    scope_format      TEXT,
    scope_topic       TEXT,
    -- House rules only: the check in engine/checks.rs and its mode.
    check_key         TEXT,
    mode              TEXT CHECK (mode IS NULL OR mode IN ('off', 'warn', 'block')),
    pinned            INTEGER NOT NULL DEFAULT 0,
    helpful           INTEGER NOT NULL DEFAULT 0,
    harmful           INTEGER NOT NULL DEFAULT 0,
    last_supported_at TEXT,
    merged_into       INTEGER,
    activated_at      TEXT,
    updated_at        TEXT NOT NULL
);
INSERT INTO rules_new (id, file, text, status, origin, last_supported_at, activated_at, updated_at)
SELECT id, file, text,
       CASE status WHEN 'retired' THEN 'archived' ELSE status END,
       CASE origin WHEN 'review' THEN 'edit' ELSE origin END,
       updated_at, activated_at, updated_at
FROM rules;

CREATE TABLE rule_evidence_new (
    id       INTEGER PRIMARY KEY,
    rule_id  INTEGER NOT NULL REFERENCES rules_new (id) ON DELETE CASCADE,
    -- A decision, or one of his own posts.
    event_id INTEGER REFERENCES draft_events_new (id),
    post_id  TEXT REFERENCES posts (id),
    CHECK (event_id IS NOT NULL OR post_id IS NOT NULL)
);
INSERT INTO rule_evidence_new (rule_id, event_id) SELECT rule_id, event_id FROM rule_evidence;
CREATE UNIQUE INDEX rule_evidence_event ON rule_evidence_new (rule_id, event_id)
    WHERE event_id IS NOT NULL;
CREATE UNIQUE INDEX rule_evidence_post ON rule_evidence_new (rule_id, post_id)
    WHERE post_id IS NOT NULL;

DROP TABLE rule_evidence;
DROP TABLE rules;
DROP TABLE draft_events;
ALTER TABLE rules_new RENAME TO rules;
ALTER TABLE draft_events_new RENAME TO draft_events;
ALTER TABLE rule_evidence_new RENAME TO rule_evidence;

-- Every change to a rule, and every refused one with its reason. The snapshot and the undo.
CREATE TABLE rule_ledger (
    id      INTEGER PRIMARY KEY,
    at      TEXT NOT NULL,
    actor   TEXT NOT NULL CHECK (actor IN
                ('user', 'reflect', 'review', 'curator', 'derive', 'eval')),
    model   TEXT,
    op      TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'refused')),
    reason  TEXT,
    rule_id INTEGER,
    before  TEXT,
    after   TEXT,
    -- JSON: the decision ids or post ids that caused it.
    cause   TEXT
);
CREATE INDEX rule_ledger_at ON rule_ledger (at);

-- What each draft was shown, so a rule's `helpful` count and a holdout can be worked out later.
CREATE TABLE draft_context (
    draft_id     INTEGER PRIMARY KEY REFERENCES drafts (id),
    rule_ids     TEXT NOT NULL,
    exemplar_ids TEXT NOT NULL,
    voice_id     INTEGER,
    holdout      INTEGER NOT NULL DEFAULT 0,
    prompt_hash  TEXT NOT NULL
);

-- The frozen test set: his accepted outputs, never edited, and the drafts he rejected.
CREATE TABLE eval_cases (
    id             INTEGER PRIMARY KEY,
    set_version    INTEGER NOT NULL,
    -- reply, quote or original: what the writer was asked to produce.
    kind           TEXT NOT NULL CHECK (kind IN ('original', 'quote', 'reply')),
    -- own: his hand-written post; draft: a draft he approved or posted unedited.
    origin         TEXT NOT NULL CHECK (origin IN ('own', 'draft')),
    -- What the writer would have seen: JSON {handle, text, quoted, images, format}.
    prompt_input   TEXT NOT NULL,
    gold_text      TEXT NOT NULL,
    gold_pct       REAL,
    negative       INTEGER NOT NULL DEFAULT 0,
    -- A negative's reason tag.
    reason         TEXT,
    source_post_id TEXT REFERENCES posts (id),
    source_draft_id INTEGER REFERENCES drafts (id),
    frozen_at      TEXT NOT NULL
);

CREATE TABLE eval_runs (
    id            INTEGER PRIMARY KEY,
    set_version   INTEGER NOT NULL,
    started_at    TEXT NOT NULL,
    finished_at   TEXT,
    -- What B is: the voice profile and house-rule candidates it carries.
    voice_id      INTEGER,
    generator     TEXT NOT NULL,
    judge         TEXT NOT NULL,
    wins_a        INTEGER NOT NULL DEFAULT 0,
    wins_b        INTEGER NOT NULL DEFAULT 0,
    ties          INTEGER NOT NULL DEFAULT 0,
    -- pass, fail, waiting (no cloud judge) or error.
    verdict       TEXT,
    -- JSON: per-case outputs, metrics and judge answers; the reviewer check; the gate's reasons.
    results       TEXT
);
