-- What happened in the X workspace, newest last. `ref_id` points into the table named by kind:
-- news → stories.id, draft → drafts.id, performance → posts.id, learned → rules.id.
CREATE TABLE feed_items (
    id         INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('news', 'draft', 'performance', 'learned')),
    ref_id     TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (kind, ref_id)
);

CREATE INDEX feed_items_created ON feed_items (created_at);
