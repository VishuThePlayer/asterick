-- Who follows him back (docs/design/growth-pack-direction.md G2): a reply counts 5, plus 15 when
-- the viewer and the author follow each other. Set by hand in Setup (`source = 'you'`), which a
-- read never overwrites. Additive only.
CREATE TABLE x_relations (
    handle TEXT PRIMARY KEY COLLATE NOCASE,
    follows_me INTEGER NOT NULL,
    source TEXT NOT NULL,
    seen_at TEXT NOT NULL
);
