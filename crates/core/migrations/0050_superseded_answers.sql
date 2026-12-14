-- Ask again keeps the answer it replaces as an earlier version: hidden from the model's context, shown
-- behind the reply's pager. NULL is the answer in force; a number is the version that replaced it.
ALTER TABLE messages ADD COLUMN superseded_by INTEGER;
