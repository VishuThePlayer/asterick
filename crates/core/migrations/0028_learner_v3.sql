-- Learner v3 (docs/design/learner-v3.md): learn from what posts earned, not from proxies; a
-- reviewer that is measured before it is trusted; no voice A/B.

-- Every post on his account is measured now, the ones Asterick wrote too, so the two can be
-- compared and Asterick's own results can teach it.
DROP INDEX own_post_features_kind;
ALTER TABLE own_post_features RENAME TO post_outcomes;
ALTER TABLE post_outcomes DROP COLUMN eval_case;
-- him: he wrote it. asterick: a draft, a suggestion or an autopilot item went out as written.
-- edited: Asterick's text, changed by him before it went out.
ALTER TABLE post_outcomes ADD COLUMN writer TEXT NOT NULL DEFAULT 'him'
    CHECK (writer IN ('him', 'edited', 'asterick'));
-- 1 when it went out with no click of his.
ALTER TABLE post_outcomes ADD COLUMN autopilot INTEGER NOT NULL DEFAULT 0;
-- The highest reading taken by 3 hours and by 26 hours after posting.
ALTER TABLE post_outcomes ADD COLUMN views_2h INTEGER;
ALTER TABLE post_outcomes ADD COLUMN views_24h INTEGER;
-- Replies and quotes: the views of the post answered, and this post's views per 1,000 of them.
ALTER TABLE post_outcomes ADD COLUMN parent_views INTEGER;
ALTER TABLE post_outcomes ADD COLUMN reach REAL;
-- Percentile (0-100) of reach among his own posts of the kind.
ALTER TABLE post_outcomes ADD COLUMN reach_pct REAL;
CREATE INDEX post_outcomes_kind ON post_outcomes (writer, kind, pct);

-- The ledger says each change in plain words (`summary`). The list of actors is no longer a
-- CHECK, which had to be rebuilt for every new one: user, reflect, curator, derive, outcomes,
-- study, reviewer; review and eval are in old rows only.
CREATE TABLE rule_ledger_new (
    id      INTEGER PRIMARY KEY,
    at      TEXT NOT NULL,
    actor   TEXT NOT NULL,
    model   TEXT,
    op      TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'refused')),
    reason  TEXT,
    rule_id INTEGER,
    before  TEXT,
    after   TEXT,
    -- JSON: the decision ids or post ids that caused it.
    cause   TEXT,
    summary TEXT
);
INSERT INTO rule_ledger_new (id, at, actor, model, op, outcome, reason, rule_id, before, after, cause)
SELECT id, at, actor, model, op, outcome, reason, rule_id, before, after, cause FROM rule_ledger;
DROP TABLE rule_ledger;
ALTER TABLE rule_ledger_new RENAME TO rule_ledger;
CREATE INDEX rule_ledger_at ON rule_ledger (at);

-- The voice A/B is gone. A profile is his own numbers and a description that code has checked
-- against them, so the newest one is used at once; so are the style defaults his posts support.
UPDATE voice_profiles SET status = 'archived'
WHERE status = 'live' AND EXISTS (SELECT 1 FROM voice_profiles WHERE status = 'candidate');
UPDATE voice_profiles SET status = 'live'
WHERE id = (SELECT MAX(id) FROM voice_profiles WHERE status = 'candidate');
UPDATE voice_profiles SET status = 'archived' WHERE status = 'candidate';
ALTER TABLE voice_profiles DROP COLUMN eval_run;

UPDATE rules SET status = 'archived'
WHERE file = 'house' AND status = 'active'
  AND EXISTS (SELECT 1 FROM rules newer
              WHERE newer.file = 'house' AND newer.status = 'candidate'
                AND newer.check_key = rules.check_key AND newer.scope_kind = rules.scope_kind);
UPDATE rules SET status = 'active', activated_at = updated_at
WHERE file = 'house' AND status = 'candidate';

-- Lessons from numbers used to mix his posts with Asterick's and were rewritten on every run.
-- They are derived again from the outcomes, each under a stable key.
UPDATE rules SET status = 'archived' WHERE origin = 'stats' AND status = 'active';

DROP TABLE eval_cases;
DROP TABLE eval_runs;
-- The batch review's cursor. Each decision is reflected on when it is made (`reflected_at`).
DROP TABLE learning_runs;

-- What a learning run did, in a sentence.
ALTER TABLE learning_syncs ADD COLUMN summary TEXT;

-- The reviewer is measured on pairs with a known answer that it was not shown, and trusted only
-- while it stays above its bar.
CREATE TABLE reviewer_runs (
    id       INTEGER PRIMARY KEY,
    at       TEXT    NOT NULL,
    -- The route or model that judged.
    judge    TEXT    NOT NULL,
    pairs    INTEGER NOT NULL,
    correct  INTEGER NOT NULL,
    bar      REAL    NOT NULL,
    trusted  INTEGER NOT NULL,
    -- The score a draft needs to go out, set where it best split what he took from what he
    -- turned down.
    pass_score REAL  NOT NULL,
    -- JSON: the numbers per kind of pair, and each known text's own score.
    detail   TEXT    NOT NULL
);

-- A draft's standing with the reviewer: JSON {score, beat, of, lines, judged_at}.
ALTER TABLE drafts ADD COLUMN reviewer TEXT;
