//! Work in a copy: a chat's folder becomes a git worktree in a sibling folder on a new branch
//! `chat/<slug>`. The server runs git with fixed arguments; it never merges and never pushes,
//! and no model tool can reach it. The main checkout's files are never written.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use asterick_core::chat::key_of;
use asterick_core::store::{SessionId, StoreError};
use axum::extract::{Path as UrlPath, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Serialize;
use tokio::process::Command;

use crate::error::ApiError;
use crate::routes::AppState;

const GIT_TIMEOUT: Duration = Duration::from_secs(60);
/// Copies of one chat tried before giving up on a free name.
const MAX_TRIES: u32 = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/sessions/{id}/copy", get(copy).post(make_copy))
        .route("/api/sessions/{id}/copy/open", post(open_copy))
}

/// The copy a chat works in: its branch, its folder and how many files differ from where it began.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct CopyView {
    pub branch: String,
    pub path: String,
    pub files_changed: usize,
}

/// The chat's copy, or null when its folder is not one.
async fn copy(
    State(state): State<AppState>,
    UrlPath(session): UrlPath<SessionId>,
) -> Result<Json<Option<CopyView>>, ApiError> {
    let setup = state.agent.store.chat_setup(session).await?;
    Ok(Json(match setup.workdir {
        Some(dir) => copy_view(&dir).await,
        None => None,
    }))
}

/// Makes the copy and points the chat at it.
async fn make_copy(
    State(state): State<AppState>,
    UrlPath(session): UrlPath<SessionId>,
) -> Result<Json<CopyView>, ApiError> {
    let store = &state.agent.store;
    let Some(dir) = store.chat_setup(session).await?.workdir else {
        return Err(invalid("pick a working folder first".to_owned()));
    };
    if copy_view(&dir).await.is_some() {
        return Err(ApiError::Conflict(
            "this chat already works in a copy".to_owned(),
        ));
    }
    let made = work_in_a_copy(&state.clone_root, &dir, session).await?;
    store
        .set_chat_workdir(session, Some(made.workdir.clone()))
        .await?;
    copy_view(&made.workdir).await.map(Json).ok_or_else(|| {
        ApiError::TaskFailed(format!("{} was made but git cannot read it", made.branch))
    })
}

/// Opens the copy's folder in Explorer. Only a chat copy is opened.
async fn open_copy(
    State(state): State<AppState>,
    UrlPath(session): UrlPath<SessionId>,
) -> Result<Json<()>, ApiError> {
    let setup = state.agent.store.chat_setup(session).await?;
    let view = match setup.workdir {
        Some(dir) => copy_view(&dir).await,
        None => None,
    };
    let Some(view) = view else {
        return Err(invalid("this chat does not work in a copy".to_owned()));
    };
    std::process::Command::new("explorer.exe")
        .arg(&view.path)
        .stdin(Stdio::null())
        .spawn()
        .map_err(|error| ApiError::TaskFailed(format!("could not open the folder: {error}")))?;
    Ok(Json(()))
}

#[derive(Debug)]
pub struct MadeCopy {
    pub branch: String,
    /// The chat's new folder: the copy, or the same subfolder inside it.
    pub workdir: PathBuf,
}

/// `git worktree add <sibling> -b chat/<slug>` from the repository that holds `workdir`. The
/// repository must sit under `root`; the copy goes next to it, so it does too.
pub async fn work_in_a_copy(
    root: &Path,
    workdir: &Path,
    session: impl std::fmt::Display,
) -> Result<MadeCopy, ApiError> {
    let top = PathBuf::from(
        git(workdir, &["rev-parse", "--show-toplevel"])
            .await?
            .trim(),
    );
    let inside = match (key_of(root), key_of(&top)) {
        (Ok(root), Ok(top)) => top != root && top.is_under(root.as_str()),
        _ => false,
    };
    if !inside {
        return Err(invalid(format!(
            "the repository {} is not under {}",
            top.display(),
            root.display()
        )));
    }
    let below = dunce_relative(workdir, &top).unwrap_or_default();
    let (Some(parent), Some(name)) = (top.parent(), top.file_name().and_then(|n| n.to_str()))
    else {
        return Err(invalid(format!("{} has no parent folder", top.display())));
    };
    for attempt in 1..=MAX_TRIES {
        let slug = if attempt == 1 {
            format!("s{session}")
        } else {
            format!("s{session}-{attempt}")
        };
        let branch = format!("chat/{slug}");
        let sibling = parent.join(format!("{name}.chat-{slug}"));
        let taken = git(
            &top,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ],
        )
        .await
        .is_ok();
        if taken || sibling.exists() {
            continue;
        }
        let Some(target) = sibling.to_str() else {
            return Err(invalid("the folder name is not valid text".to_owned()));
        };
        git(&top, &["worktree", "add", target, "-b", &branch]).await?;
        return Ok(MadeCopy {
            branch,
            workdir: sibling.join(below),
        });
    }
    Err(ApiError::Conflict(format!(
        "{MAX_TRIES} copies of this chat already exist"
    )))
}

/// `dir` below `top`, when it is.
fn dunce_relative(dir: &Path, top: &Path) -> Option<PathBuf> {
    let dir = std::path::absolute(dir).ok()?;
    let top = std::path::absolute(top).ok()?;
    let rest = dir.strip_prefix(&top).ok()?;
    (!rest.as_os_str().is_empty()).then(|| rest.to_path_buf())
}

/// What the copy at `dir` is, or None when `dir` is not a linked worktree on a `chat/` branch.
pub async fn copy_view(dir: &Path) -> Option<CopyView> {
    let git_dir = git(dir, &["rev-parse", "--absolute-git-dir"]).await.ok()?;
    let common = git(
        dir,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await
    .ok()?;
    if key_of(Path::new(git_dir.trim())).ok()? == key_of(Path::new(common.trim())).ok()? {
        return None;
    }
    let branch = git(dir, &["symbolic-ref", "--short", "HEAD"]).await.ok()?;
    let branch = branch.trim().to_owned();
    if !branch.starts_with("chat/") {
        return None;
    }
    let top = git(dir, &["rev-parse", "--show-toplevel"]).await.ok()?;
    let top = PathBuf::from(top.trim());
    // The branch's oldest reflog entry is the commit it was made from.
    let base = git(
        &top,
        &["log", "-g", "--format=%H", &format!("refs/heads/{branch}")],
    )
    .await
    .ok()
    .and_then(|log| log.lines().last().map(str::to_owned))
    .unwrap_or_else(|| "HEAD".to_owned());
    let mut files: Vec<String> = Vec::new();
    for listed in [
        git(&top, &["diff", "--name-only", &base]).await.ok()?,
        git(&top, &["ls-files", "--others", "--exclude-standard"])
            .await
            .ok()?,
    ] {
        files.extend(
            listed
                .lines()
                .filter(|line| !line.is_empty())
                .map(str::to_owned),
        );
    }
    files.sort();
    files.dedup();
    Some(CopyView {
        branch,
        path: top.display().to_string(),
        files_changed: files.len(),
    })
}

/// git with fixed arguments in `dir`; its own environment variables cannot redirect it.
async fn git(dir: &Path, args: &[&str]) -> Result<String, ApiError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["--no-pager", "-c", "core.quotepath=off"])
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(GIT_TIMEOUT, output)
        .await
        .map_err(|_| ApiError::TaskFailed("git took longer than a minute".to_owned()))?
        .map_err(|error| ApiError::TaskFailed(format!("git did not start: {error}")))?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(invalid(format!("git {}: {reason}", args.join(" "))));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn invalid(why: String) -> ApiError {
    StoreError::Invalid(why).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn run(dir: &Path, args: &[&str]) -> String {
        git(dir, args).await.unwrap()
    }

    #[tokio::test]
    async fn work_in_a_copy_never_touches_the_main_checkout() {
        let root = std::env::temp_dir().join(format!("asterick-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let repo = root.join("project");
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::write(repo.join("src").join("a.txt"), "one\n").unwrap();
        run(&repo, &["init", "-q", "-b", "main"]).await;
        run(
            &repo,
            &["-c", "user.name=t", "-c", "user.email=t@t", "add", "."],
        )
        .await;
        run(
            &repo,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "-m",
                "first",
            ],
        )
        .await;
        let head = run(&repo, &["rev-parse", "HEAD"]).await;
        assert!(
            copy_view(&repo).await.is_none(),
            "the main checkout is not a copy"
        );

        let made = work_in_a_copy(&root, &repo.join("src"), 7).await.unwrap();
        assert_eq!(made.branch, "chat/s7");
        assert_eq!(made.workdir, root.join("project.chat-s7").join("src"));
        let view = copy_view(&made.workdir).await.unwrap();
        assert_eq!(view.branch, "chat/s7");
        assert_eq!(view.files_changed, 0);

        // The chat edits in the copy, and adds a file.
        std::fs::write(made.workdir.join("a.txt"), "two\n").unwrap();
        std::fs::write(made.workdir.join("b.txt"), "new\n").unwrap();
        assert_eq!(copy_view(&made.workdir).await.unwrap().files_changed, 2);

        assert_eq!(run(&repo, &["status", "--porcelain"]).await, "");
        assert_eq!(run(&repo, &["rev-parse", "HEAD"]).await, head);
        assert_eq!(
            run(&repo, &["symbolic-ref", "--short", "HEAD"])
                .await
                .trim(),
            "main"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("src").join("a.txt")).unwrap(),
            "one\n"
        );
        assert!(!repo.join("src").join("b.txt").exists());
        assert!(
            git(&repo, &["rev-parse", "--verify", "refs/heads/chat/s7"])
                .await
                .is_ok()
        );

        // A second copy of the same chat takes the next free name.
        let again = work_in_a_copy(&root, &repo, 7).await.unwrap();
        assert_eq!(again.branch, "chat/s7-2");

        // A repository outside the root is refused.
        assert!(work_in_a_copy(&repo.join("src"), &repo, 7).await.is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
