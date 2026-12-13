-- What he allowed a chat to do for a while, or always. Per chat: another chat asks for its own.
CREATE TABLE chat_grants (
    id          INTEGER PRIMARY KEY,
    session_id  INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    kind        TEXT    NOT NULL CHECK (kind IN ('read', 'write', 'command')),
    -- A path key, or a command's first words joined by one space.
    prefix      TEXT    NOT NULL,
    -- NULL is "always".
    expires_at  TEXT,
    created_at  TEXT    NOT NULL,
    revoked_at  TEXT
);
CREATE INDEX chat_grants_live ON chat_grants (session_id) WHERE revoked_at IS NULL;
