-- A story is one real-world event; each source's article about it is a news item.
CREATE TABLE stories (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    first_seen_at TEXT NOT NULL
);

CREATE INDEX stories_first_seen ON stories (first_seen_at);

CREATE TABLE news_items (
    id           INTEGER PRIMARY KEY,
    story_id     INTEGER NOT NULL REFERENCES stories (id),
    source       TEXT    NOT NULL,
    url          TEXT    NOT NULL UNIQUE,
    title        TEXT    NOT NULL,
    summary      TEXT    NOT NULL,
    -- Hacker News points; null for sources without a popularity signal.
    points       INTEGER,
    published_at TEXT,
    fetched_at   TEXT    NOT NULL
);

CREATE INDEX news_items_story ON news_items (story_id);
