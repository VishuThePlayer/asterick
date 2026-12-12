-- Reply pipeline v2 (docs/design/reply-pipeline-v2.md): what a sent reply is measured by later.
-- JSON: kind, lag_minutes, parent_views, parent_replies, writer, judge, rounds, calls.
ALTER TABLE autopilot_log ADD COLUMN meta TEXT;
