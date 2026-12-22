-- Dead configuration, taken out once (audit 2026-12-15, item 9):
--   * the `judge` route (nothing ever asked for it; the `check` route does the judging, Opus first),
--   * the settings rows `learning.auto`, `learning.every_minutes` and `home_feed_state` (nothing reads
--     them; the last one fed the Home timeline fact, which is gone).
-- Running it again changes nothing: only rows that still exist are touched.
--
-- NOT YET LISTED in store/migrations.rs. Numbers are positions in that list, and 0052 is reserved
-- for the AI Studio cutover (feat/aistudio-p45): list this file right after it, never before it.
-- The server tolerates the leftover rows meanwhile: a saved route for a job it does not know is
-- skipped when read, and an unread settings row does nothing.

-- The routes as they were, for the revision below (same shape as route_revisions.before).
CREATE TEMP TABLE dead_config_before AS
SELECT json_object(
    'overrides', COALESCE((SELECT json_group_object(task, json(steps)) FROM route_overrides), json_object()),
    'local_off', json(CASE WHEN EXISTS (SELECT 1 FROM routing_flags WHERE name = 'local_off' AND value = '1')
                           THEN 'true' ELSE 'false' END)
) AS snapshot;

DELETE FROM route_overrides WHERE task = 'judge';

-- A revision named for the migration, so the change is in the revisions list; only when a route
-- changed.
INSERT INTO route_revisions (at, source, note, before, after)
SELECT strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'),
       'migration:dead-config',
       'The reviewer route (judge) was removed: nothing used it. The second reader (check) judges.',
       before.snapshot,
       after.snapshot
FROM dead_config_before AS before,
     (SELECT json_object(
          'overrides', COALESCE((SELECT json_group_object(task, json(steps)) FROM route_overrides), json_object()),
          'local_off', json(CASE WHEN EXISTS (SELECT 1 FROM routing_flags WHERE name = 'local_off' AND value = '1')
                                 THEN 'true' ELSE 'false' END)
      ) AS snapshot) AS after
WHERE before.snapshot <> after.snapshot;

DROP TABLE dead_config_before;

DELETE FROM settings WHERE key IN ('learning.auto', 'learning.every_minutes', 'home_feed_state');
