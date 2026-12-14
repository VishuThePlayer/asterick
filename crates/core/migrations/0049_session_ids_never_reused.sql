-- pragma: foreign_keys=off
-- Session ids are never handed out again: the table is rebuilt with AUTOINCREMENT. The runner turns
-- foreign keys off around this migration (the line above), because DROP TABLE with them on is an
-- implicit DELETE that would cascade through chat_images and chat_grants; it runs
-- foreign_key_check before committing. This is SQLite's documented 12-step table rebuild.
DROP TRIGGER IF EXISTS sessions_never_deleted;

CREATE TABLE sessions_new (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'chat' CHECK (kind IN ('chat', 'x_manager')),
    model      TEXT NOT NULL DEFAULT 'auto',
    thinking   TEXT NOT NULL DEFAULT 'off',
    private    INTEGER NOT NULL DEFAULT 0,
    workdir    TEXT,
    mode       TEXT NOT NULL DEFAULT 'ask',
    build      TEXT NOT NULL DEFAULT 'auto',
    deleted_at TEXT,
    purged_at  TEXT,
    deleted_by TEXT
);

INSERT INTO sessions_new (id, created_at, kind, model, thinking, private, workdir, mode, build,
                          deleted_at, purged_at, deleted_by)
SELECT id, created_at, kind, model, thinking, private, workdir, mode, build,
       deleted_at, purged_at, deleted_by
FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;

CREATE UNIQUE INDEX one_x_manager ON sessions (kind) WHERE kind = 'x_manager';
CREATE TRIGGER sessions_never_deleted BEFORE DELETE ON sessions
BEGIN
    SELECT RAISE(ABORT, 'sessions are tombstoned, not deleted');
END;

-- The counter starts above every id ever handed out, not only the ones still here (chat 27 was
-- issued three times): the next chat is 100, and every older id in a tab, script or log stays retired.
DELETE FROM sqlite_sequence WHERE name IN ('sessions', 'sessions_new');
INSERT INTO sqlite_sequence (name, seq)
VALUES ('sessions', MAX(99, (SELECT COALESCE(MAX(id), 0) FROM sessions)));
