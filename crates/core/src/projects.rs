//! Reads the commit log of a project's repo into scrubbed rows.
//!
//! One fixed `git log` command, no shell, no argument taken from the model. Only the subject,
//! the date, a short hash, the folders touched and line counts are kept: bodies, diffs and file
//! names are read from the pipe to compute those and dropped.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use tokio::process::Command;

use crate::privacy::{self, NeverMention};
use crate::store::{Commit, NewProject, Project, Store, StoreError};

const FIRST_READ: TimeDelta = TimeDelta::days(14);
/// A read starts this long before the last one, so a commit made while it ran is not missed.
const OVERLAP: TimeDelta = TimeDelta::days(1);
const MAX_COMMITS: usize = 200;
const SUBJECT_CHARS: usize = 120;
const MAX_AREAS: usize = 4;
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
const HASH_CHARS: usize = 12;
const RECORD: char = '\u{1e}';
const FIELD: char = '\u{1f}';

#[derive(Debug, thiserror::Error)]
pub enum ProjectError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("{0} is not a folder with a git repository in it")]
    NotARepo(String),
    #[error("this project has no repository")]
    NoRepo,
    #[error("reading the repository failed: {0}")]
    Git(String),
}

/// What one read found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Refreshed {
    pub new: usize,
    pub dropped: usize,
}

/// Adds a project. A folder must be a git repository; it is read once at once, so the answer
/// says how many commits Asterick found.
pub async fn add(
    store: &Store,
    project: NewProject,
) -> Result<(Project, Option<Refreshed>), ProjectError> {
    if let Some(path) = project
        .repo_path
        .as_ref()
        .filter(|path| !Path::new(path).join(".git").exists())
    {
        return Err(ProjectError::NotARepo(path.clone()));
    }
    let has_repo = project.repo_path.is_some();
    let added = store.add_project(project).await?;
    let read = if has_repo {
        Some(refresh(store, added.id).await?)
    } else {
        None
    };
    Ok((store.project(added.id).await?, read))
}

/// Reads the commits made since the last read into the store.
pub async fn refresh(store: &Store, id: i64) -> Result<Refreshed, ProjectError> {
    let project = store.project(id).await?;
    let path = project.repo_path.as_deref().ok_or(ProjectError::NoRepo)?;
    if !project.read_repo {
        return Err(ProjectError::Git(
            "reading this repository is switched off".into(),
        ));
    }
    let since = project
        .last_read_at
        .map_or_else(|| Utc::now() - FIRST_READ, |at| at - OVERLAP);
    let log = git_log(path, since).await?;
    let never = store.never_mention().await?;
    let (commits, dropped) = prepare(parse(&log), &never);
    let new = store.record_commits(id, commits, dropped).await?;
    Ok(Refreshed { new, dropped })
}

async fn git_log(path: &str, since: DateTime<Utc>) -> Result<String, ProjectError> {
    if !Path::new(path).join(".git").exists() {
        return Err(ProjectError::NotARepo(path.to_owned()));
    }
    let output = Command::new("git")
        .args([
            "-C",
            path,
            "--no-pager",
            "log",
            "--no-merges",
            "--no-ext-diff",
            "--no-textconv",
        ])
        .arg(format!("--since={}", since.to_rfc3339()))
        .args(["-n", &MAX_COMMITS.to_string(), "--date=iso-strict"])
        .arg("--pretty=format:%x1e%H%x1f%aI%x1f%s")
        .arg("--numstat")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(GIT_TIMEOUT, output)
        .await
        .map_err(|_| ProjectError::Git("git took longer than 30 seconds".into()))?
        .map_err(|error| ProjectError::Git(error.to_string()))?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr);
        return Err(ProjectError::Git(reason.trim().to_owned()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// A commit as git printed it, before scrubbing.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Raw {
    pub hash: String,
    pub committed_at: DateTime<Utc>,
    pub subject: String,
    pub areas: Vec<String>,
    pub added: i64,
    pub removed: i64,
}

fn parse(log: &str) -> Vec<Raw> {
    log.split(RECORD).filter_map(parse_record).collect()
}

fn parse_record(record: &str) -> Option<Raw> {
    let mut lines = record.lines();
    let mut head = lines.next()?.split(FIELD);
    let hash: String = head.next()?.chars().take(HASH_CHARS).collect();
    let committed_at = DateTime::parse_from_rfc3339(head.next()?).ok()?.to_utc();
    let subject = head.next()?.to_owned();
    let (mut added, mut removed) = (0, 0);
    let mut areas: Vec<String> = Vec::new();
    for line in lines {
        let mut parts = line.splitn(3, '\t');
        let (Some(plus), Some(minus), Some(file)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        added += plus.parse::<i64>().unwrap_or(0);
        removed += minus.parse::<i64>().unwrap_or(0);
        let area = area(file);
        if !areas.contains(&area) {
            areas.push(area);
        }
    }
    Some(Raw {
        hash,
        committed_at,
        subject,
        areas,
        added,
        removed,
    })
}

/// The first two folders of a file's path; `root` for a file at the top.
pub(crate) fn area(file: &str) -> String {
    let folders: Vec<&str> = file.split('/').collect();
    let folders = &folders[..folders.len().saturating_sub(1)];
    if folders.is_empty() {
        "root".to_owned()
    } else {
        folders[..folders.len().min(2)].join("/")
    }
}

/// Scrubs what is kept and drops commits whose subject holds a never-mention term. Returns how
/// many were dropped.
pub(crate) fn prepare(raw: Vec<Raw>, never: &NeverMention) -> (Vec<Commit>, usize) {
    let mut dropped = 0;
    let commits = raw
        .into_iter()
        .filter_map(|commit| {
            if never.find(&commit.subject).is_some() {
                dropped += 1;
                return None;
            }
            let subject = privacy::scrub(&commit.subject);
            Some(Commit {
                hash: commit.hash,
                committed_at: commit.committed_at,
                subject: subject.chars().take(SUBJECT_CHARS).collect(),
                areas: commit
                    .areas
                    .into_iter()
                    .take(MAX_AREAS)
                    .map(|area| {
                        if never.find(&area).is_some() {
                            "other".to_owned()
                        } else {
                            area
                        }
                    })
                    .collect(),
                added: commit.added,
                removed: commit.removed,
            })
        })
        .collect();
    (commits, dropped)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "\u{1e}aaaaaaaaaaaaaaaaaaaa\u{1f}2026-12-11T10:00:00+05:30\u{1f}Post opens the composer\n\n12\t3\tcrates/core/src/xlab/publish.rs\n4\t0\tui/src/x/DraftCard.tsx\n-\t-\tlogo.png\n\
        \u{1e}bbbbbbbbbbbbbbbbbbbb\u{1f}2026-12-10T09:00:00+05:30\u{1f}Fix C:\\Users\\vishu\\x for Acme Corp\n\n1\t1\tREADME.md\n";

    #[test]
    fn parses_subjects_counts_and_folders_only() {
        let commits = parse(LOG);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].hash, "aaaaaaaaaaaa");
        assert_eq!((commits[0].added, commits[0].removed), (16, 3));
        assert_eq!(commits[0].areas, ["crates/core", "ui/src", "root"]);
        assert_eq!(commits[1].areas, ["root"]);
    }

    #[test]
    fn scrubs_subjects_and_drops_never_mention_commits() {
        let none = NeverMention::default();
        let (kept, dropped) = prepare(parse(LOG), &none);
        assert_eq!((kept.len(), dropped), (2, 0));
        assert_eq!(kept[1].subject, "Fix [removed] for Acme Corp");

        let never = NeverMention::new(["acme corp".to_owned(), "ui/src".to_owned()]);
        let (kept, dropped) = prepare(parse(LOG), &never);
        assert_eq!((kept.len(), dropped), (1, 1));
        assert_eq!(kept[0].areas, ["crates/core", "other", "root"]);
    }

    #[tokio::test]
    async fn a_missing_folder_is_an_error_not_a_panic() {
        let store = Store::open_in_memory().unwrap();
        let project = NewProject {
            name: "Gone".into(),
            summary: String::new(),
            link: None,
            repo_path: Some("Z:\\does\\not\\exist".into()),
        };
        assert!(matches!(
            add(&store, project).await,
            Err(ProjectError::NotARepo(_))
        ));
    }
}
