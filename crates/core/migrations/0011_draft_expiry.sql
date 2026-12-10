-- Proposed drafts nobody decided on within two days are stale news. Expiry is not a rejection:
-- it says nothing about the user's taste, so it is not a draft event.
ALTER TABLE drafts ADD COLUMN expired_at TEXT;
