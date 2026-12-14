-- Claude Haiku is never used (Sonnet or Opus only): every saved relay:...haiku step is taken out,
-- once. Running it again changes nothing: only rows that still name a Haiku step are touched.
-- The ledger and the measured scores keep their old model text as history.

-- The routes as they were, for the revision below (same shape as route_revisions.before).
CREATE TEMP TABLE no_haiku_before AS
SELECT json_object(
    'overrides', COALESCE((SELECT json_group_object(task, json(steps)) FROM route_overrides), json_object()),
    'local_off', json(CASE WHEN EXISTS (SELECT 1 FROM routing_flags WHERE name = 'local_off' AND value = '1')
                           THEN 'true' ELSE 'false' END)
) AS snapshot;

-- Saved routes: the Haiku step is removed, the other steps keep their order.
UPDATE route_overrides
SET steps = (
    SELECT json_group_array(value ORDER BY CAST(key AS INTEGER))
    FROM json_each(route_overrides.steps)
    WHERE value NOT LIKE 'relay:%haiku%'
)
WHERE EXISTS (SELECT 1 FROM json_each(route_overrides.steps) WHERE value LIKE 'relay:%haiku%');

-- A route that was Haiku alone has nothing left: it goes back to the file's route.
DELETE FROM route_overrides WHERE steps = '[]';

-- A revision named for the migration, so the change is in the revisions list; only when a route
-- changed.
INSERT INTO route_revisions (at, source, note, before, after)
SELECT strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'),
       'migration:no-haiku',
       'Claude Haiku is never used: its steps were taken off the saved routes.',
       before.snapshot,
       after.snapshot
FROM no_haiku_before AS before,
     (SELECT json_object(
          'overrides', COALESCE((SELECT json_group_object(task, json(steps)) FROM route_overrides), json_object()),
          'local_off', json(CASE WHEN EXISTS (SELECT 1 FROM routing_flags WHERE name = 'local_off' AND value = '1')
                                 THEN 'true' ELSE 'false' END)
      ) AS snapshot) AS after
WHERE before.snapshot <> after.snapshot;

DROP TABLE no_haiku_before;

-- Chat choices: a chat pinned to Haiku is pinned to Sonnet.
UPDATE sessions SET model = 'relay:claude:sonnet' WHERE model LIKE 'relay:%haiku%';

-- A cap set in the picker for Haiku has no step left to hold.
DELETE FROM chat_caps WHERE step LIKE 'relay:%haiku%';
