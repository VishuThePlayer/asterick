-- The reader used to store a post as quoting itself (it took the post's own link for a quote).
-- No post quotes itself; the next read of the profile stores the real quoted post where there is one.
UPDATE posts SET quoted_id = NULL WHERE quoted_id = id;
