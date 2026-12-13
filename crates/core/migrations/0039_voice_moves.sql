-- How he makes a point (docs/design/opus-pipeline-fixes.md P3): for each of his X lines, the
-- move it makes in one sentence and a label, written once on Sync now. Additive only.
ALTER TABLE voice_corpus ADD COLUMN move TEXT;
ALTER TABLE voice_corpus ADD COLUMN move_label TEXT;
