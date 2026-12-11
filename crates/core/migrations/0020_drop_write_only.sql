-- Seven things were written and never read: the token log, and one column each on posts,
-- metric_snapshots, learning_runs and post_attempts, and two on news_items. None is a key, indexed,
-- or named in a constraint, so SQLite can drop them in place.
DROP TABLE usage;
ALTER TABLE posts DROP COLUMN source;
ALTER TABLE metric_snapshots DROP COLUMN bookmarks;
ALTER TABLE news_items DROP COLUMN published_at;
ALTER TABLE news_items DROP COLUMN fetched_at;
ALTER TABLE learning_runs DROP COLUMN ran_at;
ALTER TABLE post_attempts DROP COLUMN similarity;
