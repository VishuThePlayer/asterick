-- A deleted chat goes to the trash: hidden, kept whole (messages, pictures, grants) and restorable
-- until it is purged, 30 days later by default. A purged chat keeps its row as a tombstone, so no id
-- is ever handed out twice and a stale /c/<id> can only show its own chat or "deleted".
ALTER TABLE sessions ADD COLUMN deleted_at TEXT;
ALTER TABLE sessions ADD COLUMN purged_at TEXT;
-- Who trashed it: local, show or phone.
ALTER TABLE sessions ADD COLUMN deleted_by TEXT;

-- The rule is the database's, not a convention: nothing deletes a session row.
CREATE TRIGGER sessions_never_deleted BEFORE DELETE ON sessions
BEGIN
    SELECT RAISE(ABORT, 'sessions are tombstoned, not deleted');
END;

-- Every create, trash, restore and purge of a chat, from this machine or through the tunnel. No
-- foreign key to sessions, so a row outlives anything done to the chat.
CREATE TABLE chat_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT    NOT NULL,
    session_id  INTEGER NOT NULL,
    action      TEXT    NOT NULL
                CHECK (action IN ('create', 'trash', 'restore', 'purge', 'purge_auto', 'folder_removed')),
    -- local, show, phone, or internal (the server itself).
    caller      TEXT    NOT NULL,
    -- A show or phone session's short id, or the X-Asterick-Caller a script sent (not trusted).
    caller_id   TEXT,
    ip          TEXT,
    user_agent  TEXT,
    -- The Idempotency-Key of a create, so a retried create returns the same chat.
    request_key TEXT,
    title       TEXT,
    messages    INTEGER NOT NULL DEFAULT 0,
    images      INTEGER NOT NULL DEFAULT 0,
    -- Whether a turn or a draw was running at the time.
    running     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX chat_audit_session ON chat_audit (session_id);
CREATE INDEX chat_audit_key ON chat_audit (request_key) WHERE request_key IS NOT NULL;
