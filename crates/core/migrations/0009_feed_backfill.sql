-- Drafts made before the feed existed still need deciding, so they open the stream.
INSERT OR IGNORE INTO feed_items (kind, ref_id, created_at)
SELECT 'draft', CAST(id AS TEXT), created_at FROM drafts WHERE status IN ('proposed', 'approved');
