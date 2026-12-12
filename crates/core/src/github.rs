//! Projects from GitHub: lists the user's repos with the `gh` CLI (already signed in on this
//! machine), makes each one a project, and reads recent commits through `gh api` without cloning
//! anything. A local clone is used when one is found in the clone folder.
//!
//! Every call is a fixed argument list given to `gh` without a shell. The calls go through the
//! [`Gh`] trait, so tests answer them from a script and never reach GitHub.

use std::future::Future;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use serde::Deserialize;
use tokio::process::Command;

use crate::projects::{self, Raw};
use crate::store::{GithubRepo, Project, Store, StoreError};

const GH_TIMEOUT: Duration = Duration::from_secs(60);
const REPO_LIMIT: u32 = 200;
const FIRST_READ: TimeDelta = TimeDelta::days(14);
const OVERLAP: TimeDelta = TimeDelta::days(1);
/// Commits listed per project per read, and how many of them get their line counts fetched.
const LISTED: usize = 50;
const DETAILED: usize = 20;
const HASH_CHARS: usize = 12;
const GITHUB: &str = "https://github.com/";

#[derive(Debug, thiserror::Error)]
pub enum GithubError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("gh failed: {0}")]
    Gh(String),
    #[error("gh answered something that is not what was asked: {0}")]
    Shape(#[from] serde_json::Error),
}

/// Runs one `gh` command and returns what it printed.
pub trait Gh: Send + Sync {
    fn run(&self, args: &[String]) -> impl Future<Output = Result<String, GithubError>> + Send;
}

/// The real `gh`.
#[derive(Debug, Clone, Copy, Default)]
pub struct GhCli;

impl Gh for GhCli {
    async fn run(&self, args: &[String]) -> Result<String, GithubError> {
        let output = Command::new("gh")
            .args(args)
            .env("GH_PROMPT_DISABLED", "1")
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(GH_TIMEOUT, output)
            .await
            .map_err(|_| GithubError::Gh("gh took longer than 60 seconds".into()))?
            .map_err(|error| GithubError::Gh(error.to_string()))?;
        if !output.status.success() {
            let reason = String::from_utf8_lossy(&output.stderr);
            return Err(GithubError::Gh(reason.trim().to_owned()));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

/// What one sync did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
pub struct Synced {
    pub repos: usize,
    pub added: usize,
    /// Commits newly kept across the projects read through GitHub.
    pub commits: usize,
}

#[derive(Deserialize)]
struct RepoRow {
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(rename = "isPrivate", default)]
    is_private: bool,
    #[serde(rename = "isFork", default)]
    is_fork: bool,
    #[serde(rename = "isArchived", default)]
    is_archived: bool,
    #[serde(rename = "pushedAt", default)]
    pushed_at: Option<DateTime<Utc>>,
    url: String,
    #[serde(rename = "homepageUrl", default)]
    homepage: Option<String>,
    #[serde(rename = "primaryLanguage", default)]
    language: Option<Language>,
}

#[derive(Deserialize)]
struct Language {
    name: String,
}

/// The repos `gh` lists for the signed-in user.
///
/// # Errors
/// `gh` failed or answered something unexpected.
pub async fn list_repos(gh: &impl Gh) -> Result<Vec<GithubRepo>, GithubError> {
    let args = [
        "repo",
        "list",
        "--limit",
        &REPO_LIMIT.to_string(),
        "--json",
        "name,description,isPrivate,isFork,isArchived,pushedAt,url,homepageUrl,primaryLanguage",
    ]
    .map(str::to_owned);
    let rows: Vec<RepoRow> = serde_json::from_str(&gh.run(&args).await?)?;
    Ok(rows
        .into_iter()
        .map(|row| GithubRepo {
            full_name: row.url.strip_prefix(GITHUB).map_or_else(
                || row.name.clone(),
                |path| path.trim_matches('/').to_owned(),
            ),
            name: row.name,
            description: row.description.unwrap_or_default(),
            is_private: row.is_private,
            is_fork: row.is_fork,
            is_archived: row.is_archived,
            pushed_at: row.pushed_at,
            url: row.url,
            homepage: row.homepage.unwrap_or_default(),
            language: row.language.map(|language| language.name),
        })
        .collect())
}

/// Lists the repos, makes each a project, and reads the recent commits of the active ones that
/// have no local clone. A repo that cannot be read does not stop the others.
///
/// # Errors
/// Listing the repos failed, or the store did.
pub async fn sync(
    store: &Store,
    gh: &impl Gh,
    clone_root: Option<&Path>,
) -> Result<Synced, GithubError> {
    let repos = list_repos(gh).await?;
    let mut done = Synced {
        repos: repos.len(),
        ..Synced::default()
    };
    for repo in repos {
        let local = clone_root
            .map(|root| root.join(&repo.name))
            .filter(|path| path.join(".git").exists())
            .and_then(|path| path.to_str().map(str::to_owned));
        let (_, created) = store.upsert_github(repo, local).await?;
        done.added += usize::from(created);
    }
    for project in store.projects().await? {
        if !reads_through_github(&project) {
            continue;
        }
        match refresh_remote(store, gh, &project).await {
            Ok(kept) => done.commits += kept,
            Err(error) => {
                tracing::warn!(project = project.name, %error, "reading commits from GitHub failed");
            }
        }
    }
    Ok(done)
}

/// A project is read through GitHub when it came from there, is switched on and active, and has
/// no local clone to read instead.
#[must_use]
pub fn reads_through_github(project: &Project) -> bool {
    project.github_repo.is_some()
        && project.read_repo
        && project.status == "active"
        && !project
            .repo_path
            .as_deref()
            .is_some_and(|path| Path::new(path).join(".git").exists())
}

#[derive(Deserialize)]
struct Listed {
    sha: String,
    commit: CommitBody,
}

#[derive(Deserialize)]
struct CommitBody {
    message: String,
    author: Option<Author>,
}

#[derive(Deserialize)]
struct Author {
    date: DateTime<Utc>,
}

#[derive(Deserialize)]
struct Detail {
    #[serde(default)]
    stats: Stats,
    #[serde(default)]
    files: Vec<DetailFile>,
}

#[derive(Deserialize, Default)]
struct Stats {
    #[serde(default)]
    additions: i64,
    #[serde(default)]
    deletions: i64,
}

#[derive(Deserialize)]
struct DetailFile {
    filename: String,
}

/// Reads the commits made since the last read, through `gh api`, into the store. Returns how
/// many were new.
///
/// # Errors
/// `gh` failed or the store did.
pub async fn refresh_remote(
    store: &Store,
    gh: &impl Gh,
    project: &Project,
) -> Result<usize, GithubError> {
    let Some(repo) = project.github_repo.as_deref() else {
        return Ok(0);
    };
    let since = project
        .last_read_at
        .map_or_else(|| Utc::now() - FIRST_READ, |at| at - OVERLAP);
    let args = [
        "api".to_owned(),
        format!(
            "repos/{repo}/commits?per_page={LISTED}&since={}",
            since.format("%Y-%m-%dT%H:%M:%SZ")
        ),
    ];
    let listed: Vec<Listed> = serde_json::from_str(&gh.run(&args).await?)?;
    let known: Vec<String> = store
        .commits_since(project.id, since, 500)
        .await?
        .into_iter()
        .map(|commit| commit.hash)
        .collect();
    let mut raw = Vec::new();
    for (index, item) in listed.into_iter().enumerate() {
        let hash: String = item.sha.chars().take(HASH_CHARS).collect();
        // A merge commit has two parents and says nothing about the work.
        let subject = item.commit.message.lines().next().unwrap_or_default();
        if known.contains(&hash) || subject.starts_with("Merge ") {
            continue;
        }
        let mut commit = Raw {
            hash,
            committed_at: item
                .commit
                .author
                .map_or_else(Utc::now, |author| author.date),
            subject: subject.to_owned(),
            areas: Vec::new(),
            added: 0,
            removed: 0,
        };
        if index < DETAILED {
            let args = [
                "api".to_owned(),
                format!("repos/{repo}/commits/{}", item.sha),
            ];
            match gh
                .run(&args)
                .await
                .and_then(|text| Ok(serde_json::from_str::<Detail>(&text)?))
            {
                Ok(detail) => {
                    commit.added = detail.stats.additions;
                    commit.removed = detail.stats.deletions;
                    for file in &detail.files {
                        let area = projects::area(&file.filename);
                        if !commit.areas.contains(&area) {
                            commit.areas.push(area);
                        }
                    }
                }
                Err(error) => tracing::debug!(%error, "no line counts for a commit"),
            }
        }
        raw.push(commit);
    }
    let never = store.never_mention().await?;
    let (commits, dropped) = projects::prepare(raw, &never);
    Ok(store.record_commits(project.id, commits, dropped).await?)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    /// Answers `gh` calls from a script: the first entry whose key is in the arguments.
    struct Scripted {
        answers: Vec<(&'static str, String)>,
        asked: Mutex<Vec<String>>,
    }

    impl Scripted {
        fn new(answers: Vec<(&'static str, String)>) -> Self {
            Self {
                answers,
                asked: Mutex::new(Vec::new()),
            }
        }

        fn asked(&self) -> Vec<String> {
            self.asked
                .lock()
                .map(|asked| asked.clone())
                .unwrap_or_default()
        }
    }

    impl Gh for Scripted {
        fn run(&self, args: &[String]) -> impl Future<Output = Result<String, GithubError>> + Send {
            let line = args.join(" ");
            if let Ok(mut asked) = self.asked.lock() {
                asked.push(line.clone());
            }
            std::future::ready(
                self.answers
                    .iter()
                    .find(|(key, _)| line.contains(key))
                    .map(|(_, answer)| answer.clone())
                    .ok_or_else(|| GithubError::Gh(format!("no scripted answer for {line}"))),
            )
        }
    }

    fn repos(old_private: bool) -> String {
        let recent = (Utc::now() - TimeDelta::days(2)).to_rfc3339();
        let old = (Utc::now() - TimeDelta::days(200)).to_rfc3339();
        serde_json::json!([
            {"name": "asterick", "description": "A local AI workbench", "isPrivate": false,
             "isFork": false, "isArchived": false, "pushedAt": recent,
             "url": "https://github.com/VishuThePlayer/asterick", "homepageUrl": "",
             "primaryLanguage": {"name": "Rust"}},
            {"name": "secret-thing", "description": null, "isPrivate": true,
             "isFork": false, "isArchived": false, "pushedAt": recent,
             "url": "https://github.com/VishuThePlayer/secret-thing", "homepageUrl": "",
             "primaryLanguage": null},
            {"name": "old-site", "description": "Old", "isPrivate": old_private,
             "isFork": false, "isArchived": false, "pushedAt": old,
             "url": "https://github.com/VishuThePlayer/old-site", "homepageUrl": "https://old.example.com",
             "primaryLanguage": {"name": "TypeScript"}}
        ])
        .to_string()
    }

    fn commits() -> String {
        serde_json::json!([
            {"sha": "aaaaaaaaaaaaaaaaaaaaaaaa", "commit": {"message": "Cut the prompt to 1,155 tokens\n\nbody",
              "author": {"date": (Utc::now() - TimeDelta::hours(3)).to_rfc3339()}}},
            {"sha": "bbbbbbbbbbbbbbbbbbbbbbbb", "commit": {"message": "Merge branch 'x'",
              "author": {"date": (Utc::now() - TimeDelta::hours(4)).to_rfc3339()}}}
        ])
        .to_string()
    }

    fn detail() -> String {
        serde_json::json!({"stats": {"additions": 40, "deletions": 12},
            "files": [{"filename": "crates/core/prompts/writer.md"}, {"filename": "README.md"}]})
        .to_string()
    }

    /// A store without the two projects the migration seeds, which point at folders that exist
    /// on his machine.
    async fn fresh() -> Store {
        let store = Store::open_in_memory().unwrap();
        for project in store.projects().await.unwrap() {
            store.delete_project(project.id).await.unwrap();
        }
        store
    }

    fn script() -> Scripted {
        Scripted::new(vec![
            ("repo list", repos(false)),
            ("/commits/aaaa", detail()),
            ("/commits?", commits()),
        ])
    }

    #[tokio::test]
    async fn repos_become_projects_active_only_when_pushed_in_the_last_30_days() {
        let store = fresh().await;
        let gh = script();
        let done = sync(&store, &gh, None).await.unwrap();
        assert_eq!((done.repos, done.added), (3, 3));
        let by = |name: &str| {
            let name = name.to_owned();
            let projects = store.clone();
            async move {
                projects
                    .projects()
                    .await
                    .unwrap()
                    .into_iter()
                    .find(|project| project.name.eq_ignore_ascii_case(&name))
                    .unwrap()
            }
        };
        let asterick = by("asterick").await;
        assert_eq!(asterick.status, "active");
        assert!(asterick.may_post, "public and recent");
        assert_eq!(
            asterick.github_repo.as_deref(),
            Some("VishuThePlayer/asterick")
        );
        assert_eq!(asterick.language.as_deref(), Some("Rust"));
        let secret = by("secret-thing").await;
        assert!(secret.is_private && !secret.may_post && secret.link.is_none());
        let old = by("old-site").await;
        assert_eq!((old.status.as_str(), old.may_post), ("paused", false));
        assert_eq!(old.link.as_deref(), Some("https://old.example.com"));
    }

    #[tokio::test]
    async fn a_second_sync_keeps_his_choices_and_a_repo_turned_private_stops_being_postable() {
        let store = fresh().await;
        sync(&store, &script(), None).await.unwrap();
        let old = store
            .projects()
            .await
            .unwrap()
            .into_iter()
            .find(|project| project.name == "old-site")
            .unwrap();
        store
            .update_project(
                old.id,
                crate::store::ProjectPatch {
                    may_post: Some(true),
                    status: Some("active".into()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let gh = Scripted::new(vec![("repo list", repos(true)), ("/commits", "[]".into())]);
        let done = sync(&store, &gh, None).await.unwrap();
        assert_eq!(done.added, 0);
        let projects = store.projects().await.unwrap();
        assert_eq!(projects.len(), 3);
        let old = projects
            .iter()
            .find(|project| project.name == "old-site")
            .unwrap();
        assert!(old.is_private && !old.may_post, "turned private");
    }

    #[tokio::test]
    async fn the_seeded_projects_are_adopted_not_duplicated() {
        let store = Store::open_in_memory().unwrap();
        let gh = Scripted::new(vec![("repo list", repos(false)), ("/commits", "[]".into())]);
        sync(&store, &gh, None).await.unwrap();
        let projects = store.projects().await.unwrap();
        assert_eq!(
            projects
                .iter()
                .filter(|project| project.name.eq_ignore_ascii_case("asterick"))
                .count(),
            1
        );
        let asterick = projects.iter().find(|p| p.name == "Asterick").unwrap();
        assert_eq!(
            asterick.github_repo.as_deref(),
            Some("VishuThePlayer/asterick")
        );
        assert!(
            asterick.may_post && asterick.repo_path.is_some(),
            "his choices stay"
        );
    }

    #[tokio::test]
    async fn commits_are_read_through_gh_api_with_counts_and_merges_left_out() {
        let store = fresh().await;
        let gh = script();
        let done = sync(&store, &gh, None).await.unwrap();
        assert!(
            done.commits >= 1,
            "the merge is left out, the real commit kept"
        );
        let asterick = store
            .projects()
            .await
            .unwrap()
            .into_iter()
            .find(|project| project.name == "asterick")
            .unwrap();
        let kept = store
            .commits_since(asterick.id, Utc::now() - TimeDelta::days(1), 10)
            .await
            .unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].subject, "Cut the prompt to 1,155 tokens");
        assert_eq!((kept[0].added, kept[0].removed), (40, 12));
        assert_eq!(kept[0].areas, ["crates/core", "root"]);
        assert!(
            gh.asked()
                .iter()
                .all(|line| !line.contains("--method") && !line.contains("-X")),
            "only reads"
        );
    }

    #[tokio::test]
    async fn a_failing_gh_is_an_error_not_a_panic() {
        let store = Store::open_in_memory().unwrap();
        let gh = Scripted::new(Vec::new());
        assert!(matches!(
            sync(&store, &gh, None).await,
            Err(GithubError::Gh(_))
        ));
    }
}
