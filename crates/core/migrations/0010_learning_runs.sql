-- Where the review job got to, so each decision is reviewed once.
CREATE TABLE learning_runs (
    id            INTEGER PRIMARY KEY,
    last_event_id INTEGER NOT NULL,
    ran_at        TEXT    NOT NULL
);
