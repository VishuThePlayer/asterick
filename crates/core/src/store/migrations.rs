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
    include_str!("../../migrations/0020_drop_write_only.sql"),
    include_str!("../../migrations/0021_providers.sql"),
    include_str!("../../migrations/0022_learner_v2.sql"),
    include_str!("../../migrations/0023_autopilot.sql"),
    include_str!("../../migrations/0024_relay.sql"),
    include_str!("../../migrations/0025_self_quotes.sql"),
    include_str!("../../migrations/0026_call_keys.sql"),
    include_str!("../../migrations/0027_x_pages.sql"),
    include_str!("../../migrations/0028_learner_v3.sql"),
    include_str!("../../migrations/0029_reply_meta.sql"),
    include_str!("../../migrations/0030_voice_corpus.sql"),
    include_str!("../../migrations/0031_ship_log.sql"),
    include_str!("../../migrations/0032_view_windows.sql"),
    include_str!("../../migrations/0033_grok_advice.sql"),
    include_str!("../../migrations/0034_x_search.sql"),
    include_str!("../../migrations/0035_build_in_public.sql"),
    include_str!("../../migrations/0036_story_versions.sql"),
    include_str!("../../migrations/0037_story_retries.sql"),
    include_str!("../../migrations/0038_autopilot_safety.sql"),
    include_str!("../../migrations/0039_voice_moves.sql"),
    include_str!("../../migrations/0040_x_relations.sql"),
    include_str!("../../migrations/0041_chat_choice.sql"),
    include_str!("../../migrations/0042_chat_workdir.sql"),
    include_str!("../../migrations/0043_chat_grants.sql"),
    include_str!("../../migrations/0044_chat_mode.sql"),
    include_str!("../../migrations/0045_routing.sql"),
    include_str!("../../migrations/0046_chat_images_build.sql"),
    include_str!("../../migrations/0047_neon_direct.sql"),
    include_str!("../../migrations/0048_chat_trash.sql"),
    include_str!("../../migrations/0049_session_ids_never_reused.sql"),
    include_str!("../../migrations/0050_superseded_answers.sql"),
    include_str!("../../migrations/0051_no_haiku.sql"),
    include_str!("../../migrations/0052_reply_lookups.sql"),
];

/// The first line of a migration that rebuilds a table: it runs with foreign keys off, because
/// `DROP TABLE` with them on is an implicit `DELETE` that fires every `ON DELETE CASCADE`.
const REBUILD: &str = "-- pragma: foreign_keys=off";

/// What had to be copied before migrating: nothing, or where the copy went.
pub(super) fn backup_if_pending(
    conn: &Connection,
    backups: &std::path::Path,
) -> Result<Option<std::path::PathBuf>, super::StoreError> {
    let applied: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    // A new database has nothing to lose; one that is up to date has nothing pending.
    if applied == 0 || applied >= MIGRATIONS.len() {
        return Ok(None);
    }
    let invalid =
        |why: String| super::StoreError::Invalid(format!("no backup, so no migration: {why}"));
    std::fs::create_dir_all(backups)
        .map_err(|error| invalid(format!("{}: {error}", backups.display())))?;
    let name = format!(
        "asterick-pre-{:04}-{}.sqlite",
        MIGRATIONS.len(),
        chrono::Utc::now().format("%Y%m%d-%H%M%S")
    );
    let target = backups.join(name);
    let text = target
        .to_str()
        .ok_or_else(|| invalid("the backup path is not text".to_owned()))?;
    conn.execute("VACUUM INTO ?1", [text])
        .map_err(|error| invalid(error.to_string()))?;
    let checked = (|| -> rusqlite::Result<(String, usize)> {
        let copy =
            Connection::open_with_flags(&target, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let verdict: String = copy.pragma_query_value(None, "integrity_check", |row| row.get(0))?;
        let version: usize = copy.pragma_query_value(None, "user_version", |row| row.get(0))?;
        Ok((verdict, version))
    })();
    match checked {
        Ok((verdict, version)) if verdict == "ok" && version == applied => Ok(Some(target)),
        Ok((verdict, version)) => {
            let _ = std::fs::remove_file(&target);
            Err(invalid(format!(
                "the copy failed its check (integrity {verdict}, version {version} of {applied})"
            )))
        }
        Err(error) => {
            let _ = std::fs::remove_file(&target);
            Err(invalid(format!("the copy could not be read: {error}")))
        }
    }
}

pub(super) fn apply(conn: &mut Connection) -> rusqlite::Result<()> {
    apply_list(conn, MIGRATIONS)
}

/// A failure the runner itself raises, as SQLite would.
fn refused(code: std::ffi::c_int, why: String) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), Some(why))
}

fn apply_list(conn: &mut Connection, migrations: &[&str]) -> rusqlite::Result<()> {
    let applied: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (index, sql) in migrations.iter().enumerate().skip(applied) {
        let rebuild = sql.starts_with(REBUILD);
        let restore: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0))?;
        if rebuild {
            // Outside any transaction: inside one this pragma does nothing.
            conn.pragma_update(None, "foreign_keys", "OFF")?;
            let now: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0))?;
            if now != 0 {
                return Err(refused(
                    rusqlite::ffi::SQLITE_MISUSE,
                    format!("migration {} needs foreign keys off and they stayed on", index + 1),
                ));
            }
        }
        let result = (|| {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            if rebuild {
                let broken: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM pragma_foreign_key_check",
                    [],
                    |row| row.get(0),
                )?;
                if broken > 0 {
                    // Dropping the transaction rolls it back.
                    return Err(refused(
                        rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY,
                        format!("migration {} left {broken} broken references", index + 1),
                    ));
                }
            }
            tx.pragma_update(None, "user_version", index + 1)?;
            tx.commit()
        })();
        if rebuild {
            conn.pragma_update(None, "foreign_keys", restore)?;
        }
        result?;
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

    fn attempts(conn: &Connection) -> Vec<(i64, i64, String, String, i64, String)> {
        conn.prepare(
            "SELECT id, draft_id, mode, state, checks, declined FROM post_attempts ORDER BY id",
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

    fn columns(conn: &Connection, table: &str) -> Vec<String> {
        conn.prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    #[test]
    fn dropping_what_nothing_reads_keeps_every_row_and_every_other_column() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for (index, sql) in MIGRATIONS[..19].iter().enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", index + 1).unwrap();
        }
        let at = "'2026-12-01T10:00:00Z'";
        for sql in [
            format!("INSERT INTO sessions (id, created_at) VALUES (1, {at})"),
            format!("INSERT INTO usage VALUES (1, 10, 20, {at})"),
            format!(
                "INSERT INTO posts (id, handle, created_precision, text, has_link, is_reply, is_repost,
                                    source, first_seen_at)
                 VALUES ('42', 'big', 'exact', 'hi', 0, 0, 0, 'bridge', {at})"
            ),
            format!(
                "INSERT INTO metric_snapshots (post_id, captured_at, replies, bookmarks, views)
                 VALUES ('42', {at}, 3, 9, 500)"
            ),
            format!("INSERT INTO stories (id, title, first_seen_at) VALUES (1, 'a story', {at})"),
            format!(
                "INSERT INTO news_items (story_id, source, url, title, summary, points,
                                        published_at, fetched_at)
                 VALUES (1, 'hn', 'https://example.com/a', 'a story', 'facts', 7, {at}, {at})"
            ),
            format!("INSERT INTO learning_runs (last_event_id, ran_at) VALUES (12, {at})"),
            format!("INSERT INTO drafts (id, text, status, created_at) VALUES (1, 'text', 'approved', {at})"),
            format!(
                "INSERT INTO post_attempts (draft_id, mode, text, started_at, state, similarity)
                 VALUES (1, 'post', 'text', {at}, 'matched', 0.9)"
            ),
        ] {
            conn.execute(&sql, []).unwrap();
        }

        apply(&mut conn).unwrap();

        let version: usize = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len());
        let usage_tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'usage'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(usage_tables, 0);
        for (table, gone) in [
            ("posts", vec!["source"]),
            ("metric_snapshots", vec!["bookmarks"]),
            ("news_items", vec!["published_at", "fetched_at"]),
            ("post_attempts", vec!["similarity"]),
        ] {
            let kept = columns(&conn, table);
            assert!(
                gone.iter().all(|name| !kept.iter().any(|k| k == name)),
                "{table}: {kept:?}"
            );
        }
        // Everything else is where it was.
        let one = |sql: &str| conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(
            one("SELECT views FROM metric_snapshots WHERE post_id = '42'"),
            500
        );
        assert_eq!(
            one("SELECT points FROM news_items WHERE url = 'https://example.com/a'"),
            7
        );
        assert_eq!(
            one("SELECT COUNT(*) FROM post_attempts WHERE state = 'matched'"),
            1
        );
        assert_eq!(one("SELECT COUNT(*) FROM posts WHERE handle = 'big'"), 1);
        // The unique index on a post attempt's open draft survived the column dropping.
        let indexes =
            one("SELECT COUNT(*) FROM sqlite_master WHERE name LIKE 'post_attempts_open%'");
        assert_eq!(indexes, 2);
    }

    #[test]
    fn providers_add_tables_and_keep_posts() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for (index, sql) in MIGRATIONS[..20].iter().enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", index + 1).unwrap();
        }
        conn.execute(
            "INSERT INTO posts (id, handle, created_precision, text, has_link, is_reply, is_repost,
                                first_seen_at)
             VALUES ('42', 'big', 'exact', 'hi', 0, 0, 0, '2026-12-01T10:00:00Z')",
            [],
        )
        .unwrap();

        apply(&mut conn).unwrap();

        let (images, quoted): (String, Option<String>) = conn
            .query_row(
                "SELECT images, quoted_text FROM posts WHERE id = '42'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((images.as_str(), quoted), ("[]", None));
        assert_eq!(columns(&conn, "provider_calls").len(), 7 + 5 + 2);
        assert_eq!(columns(&conn, "image_notes").len(), 4);
    }

    #[test]
    fn the_learner_rebuild_keeps_every_rule_decision_and_piece_of_evidence() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for (index, sql) in MIGRATIONS[..21].iter().enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", index + 1).unwrap();
        }
        let at = "'2026-12-01T10:00:00Z'";
        for sql in [
            format!(
                "INSERT INTO drafts (id, text, status, created_at) VALUES (1, 'a', 'rejected', {at})"
            ),
            format!(
                "INSERT INTO draft_events (id, draft_id, kind, original_text, reason, created_at)
                 VALUES (5, 1, 'rejected', 'a', 'boring', {at})"
            ),
            format!(
                "INSERT INTO rules (id, file, text, status, origin, updated_at) VALUES
                 (1, 'style', 'never starts with just', 'active', 'review', {at}),
                 (2, 'lessons', 'old lesson', 'retired', 'stats', {at})"
            ),
            "INSERT INTO rule_evidence (rule_id, event_id) VALUES (1, 5)".to_owned(),
        ] {
            conn.execute(&sql, []).unwrap();
        }

        apply(&mut conn).unwrap();

        let one = |sql: &str| {
            conn.query_row(sql, [], |row| row.get::<_, String>(0))
                .unwrap()
        };
        assert_eq!(
            one("SELECT status || origin FROM rules WHERE id = 1"),
            "activeedit"
        );
        assert_eq!(one("SELECT status FROM rules WHERE id = 2"), "archived");
        assert_eq!(
            one(
                "SELECT CAST(COUNT(*) AS TEXT) FROM rule_evidence WHERE rule_id = 1 AND event_id = 5"
            ),
            "1"
        );
        // Old decisions are marked as read, so the micro-reflection starts with new ones only.
        assert_eq!(
            one("SELECT reflected_at FROM draft_events WHERE id = 5"),
            "2026-12-01T10:00:00Z"
        );
        // The tables still point at each other under their final names.
        conn.execute("DELETE FROM rules WHERE id = 1", []).unwrap();
        assert_eq!(one("SELECT CAST(COUNT(*) AS TEXT) FROM rule_evidence"), "0");
        // A decision may now be about a suggestion rather than a draft, but about something.
        let orphan = conn.execute(
            "INSERT INTO draft_events (kind, original_text, created_at) VALUES ('wrote_own', 'x', '2026-12-01T10:00:00Z')",
            [],
        );
        assert!(orphan.is_err());
    }

    #[test]
    fn learner_v3_keeps_his_measured_posts_and_puts_what_waited_to_use() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for (index, sql) in MIGRATIONS[..26].iter().enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", index + 1).unwrap();
        }
        let at = "'2026-12-01T10:00:00Z'";
        for sql in [
            format!(
                "INSERT INTO posts (id, handle, created_at, created_precision, text, has_link,
                     is_reply, is_repost, first_seen_at)
                 VALUES ('p1', 'me', {at}, 'exact', 'Wadu heck', 0, 0, 0, {at})"
            ),
            format!(
                "INSERT INTO own_post_features (post_id, kind, settled_views, pct, features, topic,
                     computed_at)
                 VALUES ('p1', 'original', 204, 80.0, '{{}}', 'other', {at})"
            ),
            format!(
                "INSERT INTO voice_profiles (text, built_from, built_at, status)
                 VALUES ('an older one', 5, {at}, 'candidate'),
                        ('he writes short', 12, {at}, 'candidate')"
            ),
            format!(
                "INSERT INTO rules (id, file, text, status, origin, check_key, mode, scope_kind,
                     updated_at)
                 VALUES (1, 'house', 'no emoji', 'active', 'own_posts', 'emoji', 'block',
                         'original', {at}),
                        (2, 'house', 'emoji are fine', 'candidate', 'own_posts', 'emoji', 'off',
                         'original', {at}),
                        (3, 'lessons', 'posts with media: median 33', 'active', 'stats', NULL, NULL,
                         NULL, {at})"
            ),
            format!(
                "INSERT INTO rule_ledger (at, actor, op, outcome, rule_id, after)
                 VALUES ({at}, 'derive', 'add', 'applied', 2, 'emoji are fine')"
            ),
        ] {
            conn.execute(&sql, []).unwrap();
        }

        apply(&mut conn).unwrap();

        let one = |sql: &str| {
            conn.query_row(sql, [], |row| row.get::<_, String>(0))
                .unwrap()
        };
        // His measured post is kept, as his own.
        assert_eq!(
            one("SELECT writer || ':' || settled_views FROM post_outcomes WHERE post_id = 'p1'"),
            "him:204"
        );
        // The newest profile that waited is in use; nothing waits any more.
        assert_eq!(
            one("SELECT text FROM voice_profiles WHERE status = 'live'"),
            "he writes short"
        );
        assert_eq!(
            one("SELECT CAST(COUNT(*) AS TEXT) FROM voice_profiles WHERE status = 'candidate'"),
            "0"
        );
        // The style default that waited replaces the one before it.
        assert_eq!(
            one("SELECT group_concat(status, ',') FROM (SELECT status FROM rules ORDER BY id)"),
            "archived,active,archived"
        );
        // The ledger keeps its rows and can take an actor it never listed.
        assert_eq!(one("SELECT after FROM rule_ledger"), "emoji are fine");
        conn.execute(
            "INSERT INTO rule_ledger (at, actor, op, outcome, summary)
             VALUES ('2026-12-12T00:00:00Z', 'reviewer', 'measured', 'applied', 'Right on 17 of 24')",
            [],
        )
        .unwrap();
        for gone in [
            "eval_cases",
            "eval_runs",
            "learning_runs",
            "own_post_features",
        ] {
            assert!(columns(&conn, gone).is_empty(), "{gone}");
        }
    }

    #[test]
    fn the_safety_migration_flags_the_niche_and_leaves_the_rest_off() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // The database as the previous binary left it, at version 37, with the live lists.
        for (index, sql) in MIGRATIONS[..37].iter().enumerate() {
            let tx = conn.transaction().unwrap();
            tx.execute_batch(sql).unwrap();
            tx.pragma_update(None, "user_version", index + 1).unwrap();
            tx.commit().unwrap();
        }
        for handle in [
            "xenovacom",
            "TheZachMueller",
            "UberEng",
            "sama",
            "Kalshi",
            "xQc_dailyy",
            "NakavtKO",
            "someone_new",
        ] {
            conn.execute(
                "INSERT INTO niche_authors (handle, status, added_at)
                 VALUES (?1, 'active', '2026-12-01T00:00:00Z')",
                [handle],
            )
            .unwrap();
        }
        for query in [
            "local llm min_faves:20 lang:en",
            "rust lang:en min_faves:20",
            "crypto min_faves:100 lang:en",
        ] {
            conn.execute(
                "INSERT INTO x_searches (query, added_at) VALUES (?1, '2026-12-01T00:00:00Z')",
                [query],
            )
            .unwrap();
        }
        apply(&mut conn).unwrap();
        let version: usize = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len());
        let on = |sql: &str| -> Vec<String> {
            conn.prepare(sql)
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        assert_eq!(
            on("SELECT handle FROM niche_authors WHERE auto_reply = 1 ORDER BY handle"),
            ["TheZachMueller", "UberEng", "xenovacom"]
        );
        assert_eq!(
            on("SELECT query FROM x_searches WHERE auto_reply = 1 ORDER BY id"),
            Vec::<String>::new()
        );
        // Every search starts off, and so does everything found later until he says so; the candidates carry no search yet.
        conn.execute(
            "INSERT INTO niche_authors (handle, status, added_at)
             VALUES ('later', 'suggested', '2026-12-13T00:00:00Z')",
            [],
        )
        .unwrap();
        assert_eq!(
            on("SELECT handle FROM niche_authors WHERE auto_reply = 1 AND handle = 'later'"),
            Vec::<String>::new()
        );
        assert!(columns(&conn, "reply_candidates").contains(&"via_search".to_owned()));
        // The old binary's queries still work: nothing was dropped or renamed.
        assert_eq!(
            on("SELECT handle FROM niche_authors WHERE status = 'suggested'"),
            ["later"]
        );
    }

    /// A database file at version 37 holding one account.
    fn old_file(dir: &std::path::Path) -> std::path::PathBuf {
        let path = dir.join("asterick.sqlite");
        let mut conn = Connection::open(&path).unwrap();
        for (index, sql) in MIGRATIONS[..37].iter().enumerate() {
            let tx = conn.transaction().unwrap();
            tx.execute_batch(sql).unwrap();
            tx.pragma_update(None, "user_version", index + 1).unwrap();
            tx.commit().unwrap();
        }
        conn.execute(
            "INSERT INTO niche_authors (handle, status, added_at)
             VALUES ('xenovacom', 'active', '2026-12-01T00:00:00Z')",
            [],
        )
        .unwrap();
        path
    }

    #[test]
    fn pending_migrations_are_backed_up_first_and_a_current_database_is_not() {
        let dir = std::env::temp_dir().join(format!("asterick-backup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = old_file(&dir);
        let backups = dir.join("backups");
        let store = crate::store::Store::open_with_backup(&path, &backups).unwrap();
        drop(store);
        let copies: Vec<_> = std::fs::read_dir(&backups)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        assert_eq!(copies.len(), 1);
        assert!(
            copies[0]
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(&format!("asterick-pre-{:04}-", MIGRATIONS.len()))
        );
        // The copy is the database as it was: version 37, its row, none of the new columns.
        let copy = Connection::open(&copies[0]).unwrap();
        let version: usize = copy
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 37);
        assert!(!columns(&copy, "niche_authors").contains(&"auto_reply".to_owned()));
        let rows: i64 = copy
            .query_row("SELECT COUNT(*) FROM niche_authors", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1);
        // The next start has nothing pending, so no second copy.
        drop(copy);
        drop(crate::store::Store::open_with_backup(&path, &backups).unwrap());
        assert_eq!(std::fs::read_dir(&backups).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_backup_means_no_migration() {
        let dir = std::env::temp_dir().join(format!("asterick-nobackup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = old_file(&dir);
        // The place for backups is a file, so none can be made.
        let blocked = dir.join("backups");
        std::fs::write(&blocked, "not a folder").unwrap();
        let error = crate::store::Store::open_with_backup(&path, &blocked)
            .err()
            .expect("it must refuse");
        assert!(error.to_string().contains("no backup, so no migration"));
        let conn = Connection::open(&path).unwrap();
        let version: usize = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 37, "nothing was migrated");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What the fresh posts list asks of every candidate ("answered?", "quoted?") reads an index, never the whole table.
    #[test]
    fn answered_and_quoted_lookups_use_their_index() {
        let mut conn = Connection::open_in_memory().unwrap();
        apply(&mut conn).unwrap();
        for (column, index) in [("reply_to_id", "posts_reply_to"), ("quoted_id", "posts_quoted")] {
            let steps: Vec<String> = conn
                .prepare(&format!(
                    "EXPLAIN QUERY PLAN SELECT 1 FROM posts c WHERE NOT EXISTS (
                         SELECT 1 FROM posts r WHERE r.handle = 'a' COLLATE NOCASE AND r.{column} = c.id)"
                ))
                .unwrap()
                .query_map([], |row| row.get(3))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            assert!(steps.iter().any(|step| step.contains(index)), "{steps:?}");
        }
    }

    /// 0053 (not yet listed) on an up-to-date database: the saved
    /// `judge` route and the two learning settings go, the rest stays, and a second run changes
    /// nothing.
    #[test]
    fn dead_config_leaves_once_and_a_second_run_changes_nothing() {
        const DEAD: &str = include_str!("../../migrations/0053_dead_config.sql");
        let mut conn = Connection::open_in_memory().unwrap();
        apply(&mut conn).unwrap();
        conn.execute_batch(
            r#"INSERT INTO route_overrides (task, steps) VALUES
                 ('judge', '["relay:claude:opus"]'),
                 ('reply', '["relay:claude:sonnet","relay:claude:opus"]');
               INSERT INTO settings (key, value, updated_at) VALUES
                 ('learning.auto', 'true', 'now'), ('learning.every_minutes', '60', 'now'), ('home_feed_state', 'ok', 'now'),
                 ('autopilot.seen_at', '2026-12-15T00:00:00+00:00', 'now');"#,
        )
        .unwrap();
        let state = |conn: &Connection| -> (String, String, i64) {
            conn.query_row(
                "SELECT (SELECT group_concat(task, ',') FROM route_overrides),
                        (SELECT group_concat(key, ',') FROM (SELECT key FROM settings ORDER BY key)),
                        (SELECT COUNT(*) FROM route_revisions)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap()
        };
        conn.execute_batch(DEAD).unwrap();
        let (routes, settings, revisions) = state(&conn);
        assert_eq!(routes, "reply", "the judge route is gone, the others stay");
        assert_eq!(settings, "autopilot.seen_at", "the dead settings are gone, the others stay");
        assert_eq!(revisions, 1);
        let source: String = conn
            .query_row("SELECT source FROM route_revisions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(source, "migration:dead-config");
        conn.execute_batch(DEAD).unwrap();
        assert_eq!(state(&conn), (routes, settings, revisions), "a second run changes nothing");
    }

    /// 0051 on a database at 0050 with Haiku saved on routes, in a chat and in a cap.
    #[test]
    #[allow(clippy::too_many_lines, reason = "one migration, every table it touches")]
    fn haiku_leaves_every_saved_route_once_and_a_second_run_changes_nothing() {
        use rusqlite::OptionalExtension as _;

        let mut conn = Connection::open_in_memory().unwrap();
        for (index, sql) in MIGRATIONS[..50].iter().enumerate() {
            let tx = conn.transaction().unwrap();
            tx.execute_batch(sql).unwrap();
            tx.pragma_update(None, "user_version", index + 1).unwrap();
            tx.commit().unwrap();
        }
        conn.execute_batch(
            r#"INSERT INTO route_overrides (task, steps) VALUES
                 ('judge', '["gemini:gemini-3.1-flash-lite","groq:openai/gpt-oss-120b","relay:claude:haiku"]'),
                 ('check', '["relay:claude:haiku","relay:claude:opus","gemini:gemini-3.5-flash"]'),
                 ('shiplog', '["relay:claude:haiku"]'),
                 ('reply', '["relay:claude:sonnet","relay:claude:opus"]');
               INSERT INTO sessions (id, created_at, model) VALUES
                 (1, 'now', 'relay:claude:haiku'), (2, 'now', 'relay:claude:opus'), (3, 'now', 'auto');
               INSERT INTO chat_caps (step, per_day, per_hour) VALUES
                 ('relay:claude:haiku', 10, 3), ('relay:claude:sonnet', 20, 5);"#,
        )
        .unwrap();
        apply(&mut conn).unwrap();
        let steps = |task: &str| -> Option<String> {
            conn.query_row(
                "SELECT steps FROM route_overrides WHERE task = ?1",
                [task],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
        };
        assert_eq!(
            steps("judge").as_deref(),
            Some(r#"["gemini:gemini-3.1-flash-lite","groq:openai/gpt-oss-120b"]"#)
        );
        assert_eq!(
            steps("check").as_deref(),
            Some(r#"["relay:claude:opus","gemini:gemini-3.5-flash"]"#),
            "the other steps keep their order"
        );
        assert_eq!(steps("shiplog"), None, "Haiku alone: back to the file's route");
        assert_eq!(
            steps("reply").as_deref(),
            Some(r#"["relay:claude:sonnet","relay:claude:opus"]"#),
            "a route without Haiku is not touched"
        );
        let haiku_left: i64 = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM route_overrides WHERE steps LIKE '%haiku%')
                      + (SELECT COUNT(*) FROM sessions WHERE model LIKE '%haiku%')
                      + (SELECT COUNT(*) FROM chat_caps WHERE step LIKE '%haiku%')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(haiku_left, 0);
        let (source, before, after): (String, String, String) = conn
            .query_row(
                "SELECT source, before, after FROM route_revisions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(source, "migration:no-haiku");
        let before: serde_json::Value = serde_json::from_str(&before).unwrap();
        let after: serde_json::Value = serde_json::from_str(&after).unwrap();
        assert_eq!(before["overrides"]["judge"][2], "relay:claude:haiku");
        assert_eq!(after["overrides"]["judge"].as_array().unwrap().len(), 2);
        assert!(after["overrides"].get("shiplog").is_none());
        let pins: Vec<String> = conn
            .prepare("SELECT model FROM sessions ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(pins, ["relay:claude:sonnet", "relay:claude:opus", "auto"]);
        // Every saved route now passes the step parser, which refuses Haiku.
        let saved: Vec<String> = conn
            .prepare("SELECT steps FROM route_overrides")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        for route in saved {
            let route: Vec<String> = serde_json::from_str(&route).unwrap();
            for step in route {
                assert!(
                    step.parse::<crate::providers::HopSpec>().is_ok(),
                    "{step}"
                );
            }
        }
        // Again: nothing to rewrite, no second revision.
        let counts = |conn: &Connection| -> (i64, i64, i64) {
            conn.query_row(
                "SELECT (SELECT COUNT(*) FROM route_overrides), (SELECT COUNT(*) FROM route_revisions),
                        (SELECT COUNT(*) FROM chat_caps)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap()
        };
        let first = counts(&conn);
        conn.execute_batch(MIGRATIONS[50]).unwrap();
        assert_eq!(counts(&conn), first);
        assert_eq!(first, (3, 1, 1));
    }

    /// 0047 on a database at 0046 with Relay's Gemini web steps saved everywhere.
    #[test]
    #[allow(clippy::too_many_lines, reason = "one migration, every table it touches")]
    fn neon_goes_direct_once_and_a_second_run_changes_nothing() {
        use std::fmt::Write as _;

        let mut conn = Connection::open_in_memory().unwrap();
        for (index, sql) in MIGRATIONS[..46].iter().enumerate() {
            let tx = conn.transaction().unwrap();
            tx.execute_batch(sql).unwrap();
            tx.pragma_update(None, "user_version", index + 1).unwrap();
            tx.commit().unwrap();
        }
        conn.execute_batch(
            r#"INSERT INTO route_overrides (task, steps) VALUES
                 ('reply', '["relay:claude:sonnet","relay:gemini-web:Neon","glm"]'),
                 ('chat', '["comma:gemini-web:Neon","relay:gemini-web:Neon","glm"]'),
                 ('image', '["relay:gemini-web"]'),
                 ('judge', '["gemini:gemini-3.5-flash"]');
               INSERT INTO sessions (id, created_at, model) VALUES (1, 'now', 'relay:gemini-web:Neon'), (2, 'now', 'relay:claude:sonnet');
               INSERT INTO chat_caps (step, per_day, per_hour) VALUES ('relay:gemini-web:Neon', 10, 3);
               INSERT INTO model_scores (step, kind, score, drafts, measured_on, source)
                 VALUES ('relay:gemini-web:Neon', 'reply', 5.92, 3, '2026-12-13', 'bake-off');"#,
        )
        .unwrap();
        apply(&mut conn).unwrap();
        let steps = |task: &str| -> String {
            conn.query_row(
                "SELECT steps FROM route_overrides WHERE task = ?1",
                [task],
                |row| row.get(0),
            )
            .unwrap()
        };
        assert_eq!(
            steps("reply"),
            r#"["relay:claude:sonnet","comma:gemini-web:Neon","glm"]"#
        );
        assert_eq!(
            steps("chat"),
            r#"["comma:gemini-web:Neon","glm"]"#,
            "one copy, where it first was"
        );
        assert_eq!(steps("image"), r#"["comma:gemini-web"]"#);
        assert_eq!(steps("judge"), r#"["gemini:gemini-3.5-flash"]"#);
        let (source, before, after): (String, String, String) = conn
            .query_row(
                "SELECT source, before, after FROM route_revisions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(source, "migration:neon-direct");
        let before: serde_json::Value = serde_json::from_str(&before).unwrap();
        let after: serde_json::Value = serde_json::from_str(&after).unwrap();
        assert_eq!(before["overrides"]["reply"][1], "relay:gemini-web:Neon");
        assert_eq!(after["overrides"]["reply"][1], "comma:gemini-web:Neon");
        assert_eq!(after["local_off"], false);
        let at: chrono::DateTime<chrono::Utc> = conn
            .query_row("SELECT at FROM route_revisions", [], |row| row.get(0))
            .unwrap();
        assert!(at.timestamp() > 0);
        let pins: Vec<String> = conn
            .prepare("SELECT model FROM sessions ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(pins, ["comma:gemini-web:Neon", "relay:claude:sonnet"]);
        let cap: (i64, i64) = conn
            .query_row(
                "SELECT per_day, per_hour FROM chat_caps WHERE step = 'comma:gemini-web:Neon'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(cap, (10, 3));
        let score: f64 = conn
            .query_row(
                "SELECT score FROM model_scores WHERE step = 'comma:gemini-web:Neon'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!((score - 5.92).abs() < 1e-9);
        // Again: nothing to rewrite, no second revision, no second copy.
        let dump = |conn: &Connection| -> String {
            let mut out = String::new();
            for table in [
                "route_overrides",
                "route_revisions",
                "sessions",
                "chat_caps",
                "model_scores",
            ] {
                let count: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })
                    .unwrap();
                let _ = write!(out, "{table}={count};");
            }
            for task in ["reply", "chat", "image", "judge"] {
                let steps: String = conn
                    .query_row(
                        "SELECT steps FROM route_overrides WHERE task = ?1",
                        [task],
                        |row| row.get(0),
                    )
                    .unwrap();
                out.push_str(&steps);
            }
            out
        };
        let once = dump(&conn);
        conn.execute_batch(MIGRATIONS[46]).unwrap();
        assert_eq!(dump(&conn), once);
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
            .unwrap()
    }

    fn session_columns(conn: &Connection) -> Vec<(String, String, i64, Option<String>, i64)> {
        conn.prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info('sessions')")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    #[test]
    fn the_session_rebuild_keeps_every_child_row_and_never_hands_out_an_old_id() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        apply_list(&mut conn, &MIGRATIONS[..48]).unwrap();
        let at = "2026-12-14T10:00:00Z";
        conn.execute_batch(&format!(
            "INSERT INTO sessions (id, created_at, kind) VALUES (1, '{at}', 'x_manager');
             INSERT INTO sessions (id, created_at, model, workdir, mode, build) VALUES (26, '{at}', 'glm', 'C:/w', 'plan', 'files');
             INSERT INTO sessions (id, created_at, deleted_at, deleted_by) VALUES (27, '{at}', '{at}', 'show');
             INSERT INTO messages (session_id, seq, body, created_at) VALUES (26, 1, '{{}}', '{at}'), (27, 1, '{{}}', '{at}');
             INSERT INTO chat_images (id, session_id, path, mime, width, height, bytes, prompt, source, created_at)
                 VALUES ('img_a', 26, 'a.png', 'image/png', 1, 1, 1, 'fox', 'chip', '{at}'),
                        ('img_b', 27, 'b.png', 'image/png', 1, 1, 1, 'owl', 'tool', '{at}');
             INSERT INTO chat_grants (session_id, kind, prefix, created_at) VALUES (26, 'read', 'C:/w', '{at}'), (27, 'command', 'git status', '{at}');"
        ))
        .unwrap();
        let children = ["sessions", "messages", "chat_images", "chat_grants"];
        let before: Vec<i64> = children.iter().map(|table| count(&conn, table)).collect();
        let shape = session_columns(&conn);

        apply(&mut conn).unwrap();

        // The cascade did not fire: every child row is still there.
        let after: Vec<i64> = children.iter().map(|table| count(&conn, table)).collect();
        assert_eq!(after, before);
        assert_eq!(session_columns(&conn), shape);
        let (model, workdir, deleted_by): (String, String, String) = conn
            .query_row(
                "SELECT s.model, s.workdir, t.deleted_by FROM sessions s, sessions t WHERE s.id = 26 AND t.id = 27",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((model.as_str(), workdir.as_str(), deleted_by.as_str()), ("glm", "C:/w", "show"));
        for (kind, name) in [("index", "one_x_manager"), ("trigger", "sessions_never_deleted")] {
            let found: i64 = conn
                .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = ?1 AND name = ?2", [kind, name], |row| row.get(0))
                .unwrap();
            assert_eq!(found, 1, "{name}");
        }
        assert_eq!(count(&conn, "pragma_foreign_key_check"), 0);
        let keys: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0)).unwrap();
        assert_eq!(keys, 1);
        // The next chat is 100, whatever ids were handed out and lost before.
        conn.execute("INSERT INTO sessions (created_at) VALUES (?1)", [at]).unwrap();
        assert_eq!(conn.last_insert_rowid(), 100);
        assert!(conn.execute("DELETE FROM sessions WHERE id = 100", []).is_err());
        assert!(conn.execute("INSERT INTO sessions (created_at, kind) VALUES (?1, 'x_manager')", [at]).is_err());
        // The foreign keys still hold.
        assert!(conn.execute("INSERT INTO messages (session_id, seq, body, created_at) VALUES (5000, 1, '{}', ?1)", [at]).is_err());
    }

    #[test]
    fn a_rebuild_that_breaks_a_reference_rolls_back() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let list = [
            "CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (parent INTEGER NOT NULL REFERENCES parent (id));",
            "-- pragma: foreign_keys=off\nINSERT INTO child (parent) VALUES (999);",
        ];
        assert!(apply_list(&mut conn, &list).is_err());
        let version: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        assert_eq!(version, 1);
        assert_eq!(count(&conn, "child"), 0);
        let keys: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0)).unwrap();
        assert_eq!(keys, 1);
    }
}
