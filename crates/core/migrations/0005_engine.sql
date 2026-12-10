-- Engine output on drafts. The status rules of 0003 are unchanged: engine drafts start as
-- 'proposed' and only the user approves them.
ALTER TABLE drafts ADD COLUMN story_id INTEGER REFERENCES stories (id);
ALTER TABLE drafts ADD COLUMN score REAL;
ALTER TABLE drafts ADD COLUMN review_note TEXT;
ALTER TABLE drafts ADD COLUMN media_kind TEXT;
ALTER TABLE drafts ADD COLUMN media_query TEXT;

-- Set once the engine has handled a story, with the reason when it wrote nothing.
ALTER TABLE stories ADD COLUMN processed_at TEXT;
ALTER TABLE stories ADD COLUMN engine_note TEXT;
