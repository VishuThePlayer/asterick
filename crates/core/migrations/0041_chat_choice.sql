-- The model and thinking level picked for each chat, and whether it is locked to this machine.
ALTER TABLE sessions ADD COLUMN model TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE sessions ADD COLUMN thinking TEXT NOT NULL DEFAULT 'off';
ALTER TABLE sessions ADD COLUMN private INTEGER NOT NULL DEFAULT 0;

-- Caps the owner set from the chat picker, per route step. They count and hold chat work only;
-- a step with no row (and no [[providers.caps]] entry) is unlimited.
CREATE TABLE chat_caps (
    step TEXT PRIMARY KEY,
    per_day INTEGER,
    per_hour INTEGER
);
