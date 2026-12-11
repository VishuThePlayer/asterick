//! Ordered SQL migrations, tracked with `PRAGMA user_version`.

use rusqlite::Connection;

const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_sessions.sql"),
    include_str!("../../migrations/0002_xlab.sql"),
    include_str!("../../migrations/0003_drafts.sql"),
    include_str!("../../migrations/0004_news.sql"),
    include_str!("../../migrations/0005_engine.sql"),
    include_str!("../../migrations/0006_session_kind.sql"),
    include_str!("../../migrations/0007_feed.sql"),
    include_str!("../../migrations/0008_learning.sql"),
    include_str!("../../migrations/0009_feed_backfill.sql"),
    include_str!("../../migrations/0010_learning_runs.sql"),
    include_str!("../../migrations/0011_draft_expiry.sql"),
    include_str!("../../migrations/0012_replies.sql"),
    include_str!("../../migrations/0013_learning_sync.sql"),
    include_str!("../../migrations/0014_post_attempts.sql"),
    include_str!("../../migrations/0015_reply_first.sql"),
    include_str!("../../migrations/0016_authors.sql"),
    include_str!("../../migrations/0017_projects.sql"),
];

pub(super) fn apply(conn: &mut Connection) -> rusqlite::Result<()> {
    let applied: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(applied) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index + 1)?;
        tx.commit()?;
    }
    Ok(())
}
