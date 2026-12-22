-- The fresh posts list asks, for every open candidate, whether he already answered or quoted it. Without these
-- each question read the whole posts table: 8 s with the store held, on 1,000 candidates and 3,600 posts.
CREATE INDEX IF NOT EXISTS posts_reply_to ON posts (reply_to_id) WHERE reply_to_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_quoted ON posts (quoted_id) WHERE quoted_id IS NOT NULL;
