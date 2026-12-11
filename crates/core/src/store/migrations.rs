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
    include_str!("../../migrations/0018_tasks.sql"),
    include_str!("../../migrations/0019_reply_attempts.sql"),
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A database as it was at version 17, with an attempt in each state and a candidate.
    fn at_version_17() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for (index, sql) in MIGRATIONS[..17].iter().enumerate() {
            let tx = conn.transaction().unwrap();
            tx.execute_batch(sql).unwrap();
            tx.pragma_update(None, "user_version", index + 1).unwrap();
            tx.commit().unwrap();
        }
        for draft in 1..=5 {
            conn.execute(
                "INSERT INTO drafts (id, text, status, created_at) VALUES (?1, 'text', 'approved', '2026-12-01T10:00:00Z')",
                [draft],
            )
            .unwrap();
        }
        for (draft, state) in [
            (1, "watching"),
            (2, "unseen"),
            (3, "matched"),
            (4, "manual"),
            (5, "cancelled"),
        ] {
            conn.execute(
                "INSERT INTO post_attempts (draft_id, mode, target_id, text, started_at, state, checks,
                                            declined, similarity)
                 VALUES (?1, 'reply', '42', 'text', '2026-12-01T10:00:00Z', ?2, 2, 'a b', 0.75)",
                rusqlite::params![draft, state],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO posts (id, handle, created_precision, text, has_link, is_reply, is_repost,
                                source, first_seen_at)
             VALUES ('42', 'big', 'exact', 'hi', 0, 0, 0, 'read', '2026-12-01T10:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO reply_candidates (post_id, found_at, state, expires_at)
             VALUES ('42', '2026-12-01T10:00:00Z', 'quoted', '2026-12-01T12:00:00Z')",
            [],
        )
        .unwrap();
        conn
    }

    fn attempts(conn: &Connection) -> Vec<(i64, i64, String, String, i64, String, f64)> {
        conn.prepare(
            "SELECT id, draft_id, mode, state, checks, declined, similarity FROM post_attempts ORDER BY id",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    }

    #[test]
    fn reply_attempts_keep_every_row_and_the_one_open_attempt_rule() {
        let mut conn = at_version_17();
        let before = attempts(&conn);
        assert_eq!(before.len(), 5);

        apply(&mut conn).unwrap();

        assert_eq!(attempts(&conn), before);
        let version: usize = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len());
        // One open attempt per draft, still.
        let second = conn.execute(
            "INSERT INTO post_attempts (draft_id, mode, text, started_at, state)
             VALUES (1, 'post', 'again', '2026-12-01T11:00:00Z', 'watching')",
            [],
        );
        assert!(second.is_err());
        // A reply attempt needs no draft, only a parent; one per parent.
        let reply = "INSERT INTO post_attempts (mode, target_id, text, started_at, state)
                     VALUES ('reply', '42', 'hello', '2026-12-01T11:00:00Z', 'watching')";
        conn.execute(reply, []).unwrap();
        assert!(conn.execute(reply, []).is_err());
        let orphan = conn.execute(
            "INSERT INTO post_attempts (mode, text, started_at, state)
             VALUES ('reply', 'hello', '2026-12-01T11:00:00Z', 'cancelled')",
            [],
        );
        assert!(orphan.is_err());
        // The candidate survived and may now be marked replied.
        conn.execute("UPDATE reply_candidates SET state = 'replied'", [])
            .unwrap();
    }
}
