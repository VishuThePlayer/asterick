-- How much a chat may do on its own: ask, plan or auto_edits. Only he sets it.
ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'ask';
