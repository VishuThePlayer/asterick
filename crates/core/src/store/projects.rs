//! Projects the user is building, the commit subjects read from their repos, the "Now building"
//! line, the never-mention list and the build-in-public backlog's progress.

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{Store, StoreError};
use crate::privacy::NeverMention;

pub const MAX_NOTE_CHARS: usize = 200;
const MAX_NAME_CHARS: usize = 60;
const MAX_SUMMARY_CHARS: usize = 200;
const MAX_TERM_CHARS: usize = 80;
/// Where a backlog episode's story points: not a page, so it is never shown as a link.
pub const EPISODE_URL_PREFIX: &str = "backlog://build-in-public/";

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub id: i64,
    pub name: String,
    pub summary: String,
    pub link: Option<String>,
    /// `active`, `paused` or `done`.
    pub status: String,
    pub repo_path: Option<String>,
    pub read_repo: bool,
    pub may_post: bool,
    pub last_read_at: Option<DateTime<Utc>>,
    pub last_commit_at: Option<DateTime<Utc>>,
    /// Commits left out because their subject held a never-mention term.
    pub dropped: i64,
}

#[derive(Debug, Clone)]
pub struct NewProject {
    pub name: String,
    pub summary: String,
    pub link: Option<String>,
    pub repo_path: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ProjectPatch {
    pub name: Option<String>,
    pub summary: Option<String>,
    /// An empty string removes the link.
    pub link: Option<String>,
    pub status: Option<String>,
    pub read_repo: Option<bool>,
    pub may_post: Option<bool>,
}

/// One commit as kept: the subject scrubbed, the folders it touched, the line counts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Commit {
    pub hash: String,
    pub committed_at: DateTime<Utc>,
    pub subject: String,
    pub areas: Vec<String>,
    pub added: i64,
    pub removed: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NeverTerm {
    pub id: i64,
    pub term: String,
    pub note: String,
}

/// How far one backlog episode has come.
#[derive(Debug, Clone, Serialize)]
pub struct EpisodeProgress {
    pub seq: i64,
    pub story_id: Option<i64>,
    /// The user posted it: a draft of it was posted, or the user said so.
    pub posted: bool,
    /// Drafts of it still in the Queue or already decided.
    pub drafts: i64,
    pub attempts: i64,
}

const PROJECT_SELECT: &str = "SELECT p.id, p.name, p.summary, p.link, p.status, p.repo_path,
        p.read_repo, p.may_post, p.last_read_at, p.dropped,
        (SELECT MAX(committed_at) FROM project_commits WHERE project_id = p.id)
     FROM projects p";

fn project_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        summary: row.get(2)?,
        link: row.get(3)?,
        status: row.get(4)?,
        repo_path: row.get(5)?,
        read_repo: row.get(6)?,
        may_post: row.get(7)?,
        last_read_at: row.get(8)?,
        dropped: row.get(9)?,
        last_commit_at: row.get(10)?,
    })
}

fn invalid(message: &str) -> StoreError {
    StoreError::Invalid(message.to_owned())
}

fn clean(text: &str, limit: usize, what: &str) -> Result<String, StoreError> {
    let text = text.trim();
    if text.chars().count() > limit {
        return Err(StoreError::Invalid(format!(
            "{what} is over {limit} characters"
        )));
    }
    Ok(text.to_owned())
}

fn clean_link(link: &str) -> Result<Option<String>, StoreError> {
    let link = link.trim();
    if link.is_empty() {
        return Ok(None);
    }
    if !(link.starts_with("https://") || link.starts_with("http://")) {
        return Err(invalid("the link must start with http:// or https://"));
    }
    Ok(Some(link.to_owned()))
}

impl Store {
    pub async fn projects(&self) -> Result<Vec<Project>, StoreError> {
        self.call(|conn| {
            let mut statement =
                conn.prepare_cached(&format!("{PROJECT_SELECT} ORDER BY p.created_at, p.id"))?;
            let rows = statement.query_map([], project_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    pub async fn project(&self, id: i64) -> Result<Project, StoreError> {
        self.call(move |conn| {
            conn.query_row(
                &format!("{PROJECT_SELECT} WHERE p.id = ?1"),
                [id],
                project_from_row,
            )
            .optional()?
            .ok_or_else(|| StoreError::Invalid(format!("project {id} does not exist")))
        })
        .await
    }

    /// A new project reads its repo and may not be posted about until the user says so.
    pub async fn add_project(&self, project: NewProject) -> Result<Project, StoreError> {
        let name = clean(&project.name, MAX_NAME_CHARS, "the name")?;
        if name.is_empty() {
            return Err(invalid("a project needs a name"));
        }
        let summary = clean(&project.summary, MAX_SUMMARY_CHARS, "the one-line summary")?;
        let link = project.link.as_deref().map_or(Ok(None), clean_link)?;
        let id = self
            .call(move |conn| {
                conn.execute(
                    "INSERT INTO projects (name, summary, link, repo_path, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![name, summary, link, project.repo_path, Utc::now()],
                )
                .map_err(|error| match error {
                    rusqlite::Error::SqliteFailure(failure, _)
                        if failure.code == rusqlite::ErrorCode::ConstraintViolation =>
                    {
                        invalid("a project with that name or folder already exists")
                    }
                    other => other.into(),
                })?;
                Ok(conn.last_insert_rowid())
            })
            .await?;
        self.project(id).await
    }

    pub async fn update_project(
        &self,
        id: i64,
        patch: ProjectPatch,
    ) -> Result<Project, StoreError> {
        let name = patch
            .name
            .as_deref()
            .map(|name| clean(name, MAX_NAME_CHARS, "the name"))
            .transpose()?
            .filter(|name| !name.is_empty());
        let summary = patch
            .summary
            .as_deref()
            .map(|text| clean(text, MAX_SUMMARY_CHARS, "the one-line summary"))
            .transpose()?;
        let link = patch.link.as_deref().map(clean_link).transpose()?;
        if let Some(status) = &patch.status
            && !["active", "paused", "done"].contains(&status.as_str())
        {
            return Err(invalid("status is active, paused or done"));
        }
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE projects SET
                    name = COALESCE(?2, name),
                    summary = COALESCE(?3, summary),
                    link = CASE WHEN ?4 THEN ?5 ELSE link END,
                    status = COALESCE(?6, status),
                    read_repo = COALESCE(?7, read_repo),
                    may_post = COALESCE(?8, may_post)
                 WHERE id = ?1",
                params![
                    id,
                    name,
                    summary,
                    link.is_some(),
                    link.flatten(),
                    patch.status,
                    patch.read_repo,
                    patch.may_post,
                ],
            )?;
            if changed == 0 {
                return Err(StoreError::Invalid(format!("project {id} does not exist")));
            }
            Ok(())
        })
        .await?;
        self.project(id).await
    }

    pub async fn delete_project(&self, id: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute("DELETE FROM projects WHERE id = ?1", [id])?;
            Ok(())
        })
        .await
    }

    /// Keeps the commits not seen before and adds `dropped` to the project's count.
    pub async fn record_commits(
        &self,
        project_id: i64,
        commits: Vec<Commit>,
        dropped: usize,
    ) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let mut kept = 0;
            for commit in &commits {
                kept += tx.execute(
                    "INSERT OR IGNORE INTO project_commits
                        (project_id, hash, committed_at, subject, areas, added, removed)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        project_id,
                        commit.hash,
                        commit.committed_at,
                        commit.subject,
                        serde_json::to_string(&commit.areas)?,
                        commit.added,
                        commit.removed,
                    ],
                )?;
            }
            tx.execute(
                "UPDATE projects SET last_read_at = ?2, dropped = dropped + ?3 WHERE id = ?1",
                params![project_id, Utc::now(), dropped],
            )?;
            tx.commit()?;
            Ok(kept)
        })
        .await
    }

    /// Stored commits newer than `since`, newest first.
    pub async fn commits_since(
        &self,
        project_id: i64,
        since: DateTime<Utc>,
        limit: usize,
    ) -> Result<Vec<Commit>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT hash, committed_at, subject, areas, added, removed FROM project_commits
                 WHERE project_id = ?1 AND committed_at >= ?2
                 ORDER BY committed_at DESC LIMIT ?3",
            )?;
            let rows = statement.query_map(params![project_id, since, limit], |row| {
                let areas: String = row.get(3)?;
                Ok(Commit {
                    hash: row.get(0)?,
                    committed_at: row.get(1)?,
                    subject: row.get(2)?,
                    areas: serde_json::from_str(&areas).unwrap_or_default(),
                    added: row.get(4)?,
                    removed: row.get(5)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// The "Now building" line, when the user has written one.
    pub async fn now_building(&self) -> Result<Option<String>, StoreError> {
        self.call(|conn| {
            let text: Option<String> = conn
                .query_row(
                    "SELECT text FROM build_notes ORDER BY id DESC LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(text.filter(|text| !text.is_empty()))
        })
        .await
    }

    /// Saves the line; empty text clears it.
    pub async fn set_now_building(&self, text: &str) -> Result<(), StoreError> {
        let text = clean(text, MAX_NOTE_CHARS, "the note")?;
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO build_notes (text, created_at) VALUES (?1, ?2)",
                params![text, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn never_mention_terms(&self) -> Result<Vec<NeverTerm>, StoreError> {
        self.call(|conn| {
            let mut statement =
                conn.prepare_cached("SELECT id, term, note FROM never_mention ORDER BY term")?;
            let rows = statement.query_map([], |row| {
                Ok(NeverTerm {
                    id: row.get(0)?,
                    term: row.get(1)?,
                    note: row.get(2)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// The list, ready to match against text.
    pub async fn never_mention(&self) -> Result<NeverMention, StoreError> {
        Ok(NeverMention::new(
            self.never_mention_terms()
                .await?
                .into_iter()
                .map(|term| term.term),
        ))
    }

    pub async fn add_never_term(&self, term: &str, note: &str) -> Result<(), StoreError> {
        let term = clean(term, MAX_TERM_CHARS, "the term")?;
        let note = clean(note, MAX_SUMMARY_CHARS, "the note")?;
        if term.is_empty() {
            return Err(invalid("write the word or name to keep out of posts"));
        }
        self.call(move |conn| {
            conn.execute(
                "INSERT OR IGNORE INTO never_mention (term, note) VALUES (?1, ?2)",
                params![term, note],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn delete_never_term(&self, id: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute("DELETE FROM never_mention WHERE id = ?1", [id])?;
            Ok(())
        })
        .await
    }

    /// Where every episode stands. A posted draft marks its episode posted first, so an
    /// episode the user has posted is never drafted again.
    pub async fn backlog_progress(&self) -> Result<Vec<EpisodeProgress>, StoreError> {
        self.call(|conn| {
            conn.execute(
                "UPDATE backlog_episodes SET posted = 1 WHERE posted = 0 AND story_id IN
                    (SELECT story_id FROM drafts WHERE status = 'posted')",
                [],
            )?;
            let mut statement = conn.prepare_cached(
                "SELECT e.seq, e.story_id, e.posted,
                        (SELECT COUNT(*) FROM drafts WHERE story_id = e.story_id),
                        (SELECT COUNT(*) FROM backlog_runs WHERE seq = e.seq)
                 FROM backlog_episodes e ORDER BY e.seq",
            )?;
            let rows = statement.query_map([], |row| {
                Ok(EpisodeProgress {
                    seq: row.get(0)?,
                    story_id: row.get(1)?,
                    posted: row.get(2)?,
                    drafts: row.get(3)?,
                    attempts: row.get(4)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Times the schedule started a draft since `since`, oldest first.
    pub async fn backlog_runs_since(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<DateTime<Utc>>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT started_at FROM backlog_runs WHERE started_at >= ?1 ORDER BY started_at",
            )?;
            let rows = statement.query_map([since], |row| row.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Records an attempt at an episode and returns its story, creating it the first time. The
    /// story is stored as handled, so the news engine never picks it up on its own; its one
    /// item holds the facts and nothing else.
    pub async fn start_episode(
        &self,
        seq: i64,
        title: String,
        facts: Vec<String>,
    ) -> Result<i64, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            tx.execute(
                "INSERT INTO backlog_runs (seq, started_at) VALUES (?1, ?2)",
                params![seq, now],
            )?;
            let known: Option<i64> = tx
                .query_row(
                    "SELECT story_id FROM backlog_episodes WHERE seq = ?1",
                    [seq],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            let story_id = if let Some(story_id) = known {
                story_id
            } else {
                tx.execute(
                    "INSERT INTO stories (title, first_seen_at, processed_at, engine_note)
                     VALUES (?1, ?2, ?2, 'build-in-public episode')",
                    params![title, now],
                )?;
                let story_id = tx.last_insert_rowid();
                tx.execute(
                    "INSERT INTO news_items (story_id, source, url, title, summary, fetched_at)
                     VALUES (?1, 'build-in-public', ?2, ?3, ?4, ?5)",
                    params![
                        story_id,
                        format!("{EPISODE_URL_PREFIX}{seq}"),
                        title,
                        facts.join("\n"),
                        now
                    ],
                )?;
                tx.execute(
                    "INSERT INTO backlog_episodes (seq, story_id) VALUES (?1, ?2)
                     ON CONFLICT (seq) DO UPDATE SET story_id = ?2",
                    params![seq, story_id],
                )?;
                story_id
            };
            tx.commit()?;
            Ok(story_id)
        })
        .await
    }

    /// The user says this episode is already posted, so the schedule skips it.
    pub async fn mark_episode_posted(&self, seq: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO backlog_episodes (seq, posted) VALUES (?1, 1)
                 ON CONFLICT (seq) DO UPDATE SET posted = 1",
                [seq],
            )?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(name: &str) -> NewProject {
        NewProject {
            name: name.into(),
            summary: "A thing.".into(),
            link: None,
            repo_path: None,
        }
    }

    #[tokio::test]
    async fn projects_keep_their_switches_and_reject_duplicates() {
        let store = Store::open_in_memory().unwrap();
        let project = store.add_project(new("Tilde")).await.unwrap();
        assert!(project.read_repo && !project.may_post);
        let patched = store
            .update_project(
                project.id,
                ProjectPatch {
                    may_post: Some(true),
                    link: Some("https://example.com".into()),
                    ..ProjectPatch::default()
                },
            )
            .await
            .unwrap();
        assert!(patched.may_post && patched.read_repo);
        assert_eq!(patched.link.as_deref(), Some("https://example.com"));
        assert!(store.add_project(new("tilde")).await.is_err());
        assert!(
            store
                .update_project(
                    project.id,
                    ProjectPatch {
                        link: Some("javascript:alert(1)".into()),
                        ..ProjectPatch::default()
                    }
                )
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn the_note_and_the_never_mention_list_round_trip() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.now_building().await.unwrap(), None);
        store
            .set_now_building("skills the agent can read")
            .await
            .unwrap();
        assert_eq!(
            store.now_building().await.unwrap().as_deref(),
            Some("skills the agent can read")
        );
        store.set_now_building("").await.unwrap();
        assert_eq!(store.now_building().await.unwrap(), None);
        assert!(store.set_now_building(&"x".repeat(201)).await.is_err());

        store.add_never_term("Acme", "").await.unwrap();
        store.add_never_term("acme", "").await.unwrap();
        let terms = store.never_mention_terms().await.unwrap();
        assert_eq!(terms.len(), 1);
        assert!(
            store
                .never_mention()
                .await
                .unwrap()
                .find("at ACME today")
                .is_some()
        );
        store.delete_never_term(terms[0].id).await.unwrap();
        assert!(store.never_mention_terms().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn episodes_are_drafted_once_and_a_posted_draft_marks_them() {
        let store = Store::open_in_memory().unwrap();
        let first = store
            .start_episode(1, "The idea".into(), vec!["It is local.".into()])
            .await
            .unwrap();
        assert_eq!(
            store
                .start_episode(1, "The idea".into(), vec![])
                .await
                .unwrap(),
            first
        );
        let progress = store.backlog_progress().await.unwrap();
        assert_eq!((progress[0].attempts, progress[0].posted), (2, false));
        store.mark_episode_posted(2).await.unwrap();
        let progress = store.backlog_progress().await.unwrap();
        assert!(
            progress
                .iter()
                .any(|episode| episode.seq == 2 && episode.posted)
        );
        let day_ago = Utc::now() - chrono::TimeDelta::days(1);
        assert_eq!(store.backlog_runs_since(day_ago).await.unwrap().len(), 2);
    }
}
