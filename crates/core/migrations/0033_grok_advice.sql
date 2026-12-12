-- Grok-advice work (docs/design/research-grok-premium.md sections 3, 5 and 6):
-- 1. the weekly "what I built" thread becomes one strong post, so made stories get a 'weekly' kind
--    (SQLite cannot change a CHECK in place, so the table is rebuilt; 'thread' stays for the
--    rows already made);
-- 2. each draft carries the content-mix bucket it counts toward: progress, tips or questions.
CREATE TABLE made_stories_new (
    id             INTEGER PRIMARY KEY,
    kind           TEXT NOT NULL CHECK (kind IN ('shiplog', 'thread', 'weekly', 'week', 'encore', 'remix')),
    key            TEXT NOT NULL UNIQUE,
    story_id       INTEGER REFERENCES stories (id),
    skipped        TEXT,
    not_before     TEXT,
    source_post_id TEXT,
    media          TEXT NOT NULL DEFAULT '[]',
    created_at     TEXT NOT NULL
);
INSERT INTO made_stories_new (id, kind, key, story_id, skipped, not_before, source_post_id, media, created_at)
SELECT id, kind, key, story_id, skipped, not_before, source_post_id, media, created_at FROM made_stories;
DROP TABLE made_stories;
ALTER TABLE made_stories_new RENAME TO made_stories;
CREATE INDEX made_stories_kind ON made_stories (kind, created_at);
CREATE INDEX made_stories_story ON made_stories (story_id);

ALTER TABLE drafts ADD COLUMN mix_bucket TEXT;
UPDATE drafts SET mix_bucket = CASE
    WHEN hook_type = 'question' THEN 'questions'
    WHEN hook_type = 'measured'
         OR story_id IN (SELECT story_id FROM made_stories WHERE kind IN ('shiplog', 'thread', 'weekly', 'encore'))
         OR story_id IN (SELECT story_id FROM news_items WHERE url LIKE 'backlog://build-in-public/%')
        THEN 'progress'
    ELSE 'tips' END
WHERE story_id IS NOT NULL;
