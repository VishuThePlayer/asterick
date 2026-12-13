-- The folder a chat's file tools work in; none until he picks one.
ALTER TABLE sessions ADD COLUMN workdir TEXT;
