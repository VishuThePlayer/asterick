-- Neon goes straight to Comma: every saved relay:gemini-web step becomes comma:gemini-web, once.
-- Running it again changes nothing: only rows that still name a relay:gemini-web step are touched,
-- and copies are INSERT OR IGNORE. Picture rows keep their old model text as history.

-- The routes as they were, for the revision below (same shape as route_revisions.before).
CREATE TEMP TABLE neon_direct_before AS
SELECT json_object(
    'overrides', COALESCE((SELECT json_group_object(task, json(steps)) FROM route_overrides), json_object()),
    'local_off', json(CASE WHEN EXISTS (SELECT 1 FROM routing_flags WHERE name = 'local_off' AND value = '1')
                           THEN 'true' ELSE 'false' END)
) AS snapshot;

-- Saved routes: each relay:gemini-web... step as comma:gemini-web..., in place. A route that already
-- had the direct step keeps one copy, where it first was.
UPDATE route_overrides
SET steps = (
    SELECT json_group_array(step ORDER BY first)
    FROM (
        SELECT CASE WHEN value LIKE 'relay:gemini-web%' THEN 'comma:' || substr(value, 7) ELSE value END AS step,
               MIN(CAST(key AS INTEGER)) AS first
        FROM json_each(route_overrides.steps)
        GROUP BY step
    )
)
WHERE EXISTS (SELECT 1 FROM json_each(route_overrides.steps) WHERE value LIKE 'relay:gemini-web%');

-- A revision named for the migration, so it can be undone from the revisions list; only when a
-- route changed.
INSERT INTO route_revisions (at, source, note, before, after)
SELECT strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'),
       'migration:neon-direct',
       'Neon goes straight to Comma: relay:gemini-web steps became comma:gemini-web.',
       before.snapshot,
       after.snapshot
FROM neon_direct_before AS before,
     (SELECT json_object(
          'overrides', COALESCE((SELECT json_group_object(task, json(steps)) FROM route_overrides), json_object()),
          'local_off', json(CASE WHEN EXISTS (SELECT 1 FROM routing_flags WHERE name = 'local_off' AND value = '1')
                                 THEN 'true' ELSE 'false' END)
      ) AS snapshot) AS after
WHERE before.snapshot <> after.snapshot;

DROP TABLE neon_direct_before;

-- Chat choices: a chat pinned to Gemini web through Relay is pinned to the direct step.
UPDATE sessions SET model = 'comma:' || substr(model, 7) WHERE model LIKE 'relay:gemini-web%';

-- Caps set in the picker carry over to the direct step (the old row stays, unused).
INSERT OR IGNORE INTO chat_caps (step, per_day, per_hour)
SELECT 'comma:' || substr(step, 7), per_day, per_hour FROM chat_caps WHERE step LIKE 'relay:gemini-web%';

-- Measured scores: the direct step has the same model, so the same scores (the old rows stay).
INSERT OR IGNORE INTO model_scores (step, kind, score, drafts, measured_on, source)
SELECT 'comma:' || substr(step, 7), kind, score, drafts, measured_on, source
FROM model_scores WHERE step LIKE 'relay:gemini-web%';
