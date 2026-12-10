-- 'x_manager' is the one permanent X workspace conversation; everything else is a chat.
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'
    CHECK (kind IN ('chat', 'x_manager'));
CREATE UNIQUE INDEX one_x_manager ON sessions (kind) WHERE kind = 'x_manager';
