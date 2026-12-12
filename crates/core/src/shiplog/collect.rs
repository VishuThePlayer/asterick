//! Gathers a stretch of his work per project: the commits (subject, body numbers, line counts),
//! numbers from the design notes written in it, and media files from the repo's sample folders.
//!
//! Everything kept is scrubbed: no local path, secret or never-mention term survives, and a line
//! that held one is dropped rather than half-kept. File names are read only to find notes and
//! media.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};
use regex::Regex;
use tokio::process::Command;

use crate::github::reads_through_github;
use crate::privacy::{self, NeverMention};
use crate::store::{Commit, MediaFile, Project};

const GIT_TIMEOUT: Duration = Duration::from_secs(30);
const RECORD: char = '\u{1e}';
const FIELD: char = '\u{1f}';
const END: char = '\u{1d}';
const MAX_LINE_CHARS: usize = 180;
const MAX_NUMBERS: usize = 8;
/// Added lines of design notes read per stretch: enough to find the numbers, not the whole doc.
const MAX_DOC_BYTES: usize = 200_000;
const MEDIA_EXTENSIONS: [&str; 6] = ["gif", "png", "jpg", "jpeg", "webp", "mp4"];
/// Folders whose pictures are results worth showing, not icons or fixtures.
const MEDIA_FOLDERS: [&str; 4] = ["samples", "sample", "screenshots", "shots"];

/// One commit as the ship log keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub subject: String,
    pub added: i64,
    pub removed: i64,
}

/// A project's work over one stretch of time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Work {
    pub project: String,
    /// The project's one line, in his words.
    pub summary: String,
    pub changes: Vec<Change>,
    /// Sentences with a number in them, from commit messages first and design notes after.
    pub numbers: Vec<String>,
    pub media: Vec<MediaFile>,
}

#[derive(Debug, thiserror::Error)]
pub enum CollectError {
    #[error("reading {0} failed: {1}")]
    Git(String, String),
}

/// The work of every project that may be posted about, between `from` and `to`.
pub async fn work(
    projects: &[Project],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    never: &NeverMention,
) -> Vec<Work> {
    let mut found = Vec::new();
    for project in projects
        .iter()
        .filter(|project| project.may_post && project.read_repo && project.status == "active")
        .filter(|project| !reads_through_github(project))
    {
        let Some(path) = project.repo_path.as_deref() else {
            continue;
        };
        if never.find(&project.name).is_some() {
            continue;
        }
        match project_work(project, Path::new(path), from, to, never).await {
            Ok(work) => found.push(work),
            Err(error) => {
                tracing::warn!(project = project.name, %error, "ship log: reading a repo failed");
            }
        }
    }
    found
}

/// The work of a project read through GitHub: the commits stored for it between `from` and `to`.
/// Their subjects were scrubbed when stored; numbers come from the subjects, and there are no
/// pictures without a clone.
#[must_use]
pub fn stored_work(
    project: &Project,
    commits: &[Commit],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    never: &NeverMention,
) -> Work {
    let mut changes = Vec::new();
    let mut numbers = Vec::new();
    for commit in commits
        .iter()
        .filter(|commit| commit.committed_at >= from && commit.committed_at < to)
    {
        let Some(subject) = clean_line(&commit.subject, never) else {
            continue;
        };
        for line in numbers_in(&subject) {
            if !numbers.contains(&line) && numbers.len() < MAX_NUMBERS {
                numbers.push(line);
            }
        }
        changes.push(Change {
            subject,
            added: commit.added,
            removed: commit.removed,
        });
    }
    Work {
        project: project.name.clone(),
        summary: project.summary.clone(),
        changes,
        numbers,
        media: Vec::new(),
    }
}

async fn project_work(
    project: &Project,
    repo: &Path,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    never: &NeverMention,
) -> Result<Work, CollectError> {
    let log = git(
        repo,
        &[
            "log".to_owned(),
            "--no-merges".to_owned(),
            format!("--since={}", from.to_rfc3339()),
            format!("--until={}", to.to_rfc3339()),
            "--pretty=format:%x1e%s%x1f%b%x1d".to_owned(),
            "--numstat".to_owned(),
        ],
    )
    .await?;
    let commits = parse(&log);
    let mut numbers = Vec::new();
    let mut changes = Vec::new();
    let mut docs = Vec::new();
    let mut media = Vec::new();
    for commit in &commits {
        let subject = clean_line(&commit.subject, never);
        if let Some(subject) = subject.clone() {
            changes.push(Change {
                subject,
                added: commit.added,
                removed: commit.removed,
            });
        }
        for line in numbers_in(&format!("{}\n{}", commit.subject, commit.body)) {
            if let Some(line) = clean_line(&line, never)
                && !numbers.contains(&line)
            {
                numbers.push(line);
            }
        }
        for file in &commit.files {
            if is_note(file) && !docs.contains(file) {
                docs.push(file.clone());
            }
            if is_media(file) {
                let full = repo.join(file);
                if full.exists()
                    && !media
                        .iter()
                        .any(|item: &MediaFile| Path::new(&item.path) == full)
                {
                    media.push(media_file(&project.name, &full));
                }
            }
        }
    }
    if !docs.is_empty() && numbers.len() < MAX_NUMBERS {
        let mut args = vec![
            "log".to_owned(),
            "--no-merges".to_owned(),
            format!("--since={}", from.to_rfc3339()),
            format!("--until={}", to.to_rfc3339()),
            "-p".to_owned(),
            "--format=".to_owned(),
            "--".to_owned(),
        ];
        args.extend(docs);
        let patch = git(repo, &args).await?;
        let added: String = patch
            .lines()
            .filter(|line| line.starts_with('+') && !line.starts_with("+++"))
            .map(|line| &line[1..])
            .collect::<Vec<_>>()
            .join("\n");
        let added: String = added.chars().take(MAX_DOC_BYTES).collect();
        for line in numbers_in(&added) {
            if numbers.len() >= MAX_NUMBERS {
                break;
            }
            if let Some(line) = clean_line(&line, never)
                && !numbers.contains(&line)
            {
                numbers.push(line);
            }
        }
    }
    numbers.truncate(MAX_NUMBERS);
    for file in recent_media(repo, from, to) {
        if !media.iter().any(|item| Path::new(&item.path) == file) {
            media.push(media_file(&project.name, &file));
        }
    }
    Ok(Work {
        project: project.name.clone(),
        summary: project.summary.clone(),
        changes,
        numbers,
        media,
    })
}

/// The newest rendered sample of a repo, whenever it was made: for a story about the project when
/// the day itself rendered nothing.
#[must_use]
pub fn newest_sample(project: &str, repo: &Path) -> Option<MediaFile> {
    let mut files = sample_files(repo);
    files.sort_by_key(|(_, modified)| *modified);
    files
        .pop()
        .filter(|(path, _)| has_extension(path, &["gif", "png"]))
        .map(|(path, _)| media_file(project, &path))
}

async fn git(repo: &Path, args: &[String]) -> Result<String, CollectError> {
    let name = repo.display().to_string();
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["--no-pager", "-c", "core.quotepath=off"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(GIT_TIMEOUT, output)
        .await
        .map_err(|_| CollectError::Git(name.clone(), "git took longer than 30 seconds".into()))?
        .map_err(|error| CollectError::Git(name.clone(), error.to_string()))?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(CollectError::Git(name, reason));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Raw {
    subject: String,
    body: String,
    files: Vec<String>,
    added: i64,
    removed: i64,
}

fn parse(log: &str) -> Vec<Raw> {
    log.split(RECORD)
        .filter(|record| !record.trim().is_empty())
        .filter_map(|record| {
            let (head, stat) = record.split_once(END)?;
            let (subject, body) = head.split_once(FIELD).unwrap_or((head, ""));
            let mut raw = Raw {
                subject: subject.trim().to_owned(),
                body: body.trim().to_owned(),
                ..Raw::default()
            };
            for line in stat.lines() {
                let mut parts = line.splitn(3, '\t');
                let (Some(plus), Some(minus), Some(file)) =
                    (parts.next(), parts.next(), parts.next())
                else {
                    continue;
                };
                if !is_generated(file) {
                    raw.added += plus.parse::<i64>().unwrap_or(0);
                    raw.removed += minus.parse::<i64>().unwrap_or(0);
                }
                raw.files.push(file.to_owned());
            }
            Some(raw)
        })
        .collect()
}

static NUMBER: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b\d+(?:[.,]\d+)?\s?(?:%|x\b|×|ms\b|s\b|sec|seconds?|minutes?|min\b|hours?|h\b|days?|mb\b|kb\b|gb\b|fps|k\b|views|tokens?|calls?|requests?|lines?|tests?|models?|of \d+|times|steps?|frames?|commits?|posts?|replies)",
    )
    .ok()
});

/// Sentences and list items that carry a number with a unit or a count: "8 of 9 first-try
/// passes", "rendered 4 s of animation in 0.93 s". Headings, tables and code are left out.
#[must_use]
pub fn numbers_in(text: &str) -> Vec<String> {
    let Some(number) = NUMBER.as_ref() else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for paragraph in paragraphs(text) {
        for sentence in paragraph.split_inclusive(". ") {
            let sentence = sentence.trim().trim_end_matches('.').trim();
            let words = sentence.split_whitespace().count();
            // A sentence starts with a capital or a number; a fragment of one is no fact.
            let starts_well = sentence
                .chars()
                .next()
                .is_some_and(|c| c.is_uppercase() || c.is_ascii_digit());
            if (4..=40).contains(&words)
                && starts_well
                && !sentence.contains('`')
                && number.is_match(sentence)
            {
                found.push(sentence.to_owned());
            }
        }
    }
    found
}

/// Prose joined back into paragraphs, since notes wrap their lines: a list item, a blank line,
/// a heading, a table or code starts a new one, and the last three are left out.
fn paragraphs(text: &str) -> Vec<String> {
    let mut list = Vec::new();
    let mut current = String::new();
    let mut in_code = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("```") {
            in_code = !in_code;
            list.push(std::mem::take(&mut current));
            continue;
        }
        let skip = in_code
            || line.starts_with('#')
            || line.starts_with('|')
            || line.contains("::")
            || line.contains("();");
        let item = line.starts_with("- ") || line.starts_with("* ") || line.starts_with("> ");
        if skip || line.is_empty() || item {
            list.push(std::mem::take(&mut current));
        }
        if skip || line.is_empty() {
            continue;
        }
        let line = line.trim_start_matches(['-', '*', '>', ' ']).trim();
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(line);
    }
    list.push(current);
    list.retain(|paragraph| !paragraph.is_empty());
    list
}

/// Files whose line counts say nothing about the work: lock files, renders and builds.
fn is_generated(file: &str) -> bool {
    let lower = file.to_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    matches!(
        name,
        "cargo.lock" | "package-lock.json" | "pnpm-lock.yaml" | "yarn.lock" | "bun.lockb"
    ) || lower.starts_with("dist/")
        || lower.contains("/dist/")
        || lower.starts_with("target/")
        || has_extension(Path::new(&lower), &MEDIA_EXTENSIONS)
        || has_extension(Path::new(&lower), &["svg", "snap"])
}

/// The line as it may be kept, or `None` when it held anything private.
fn clean_line(line: &str, never: &NeverMention) -> Option<String> {
    let line = line.trim();
    if line.is_empty() || privacy::violation(line, never).is_some() {
        return None;
    }
    let scrubbed = privacy::scrub(line);
    if scrubbed.contains(privacy::REMOVED) {
        return None;
    }
    Some(scrubbed.chars().take(MAX_LINE_CHARS).collect())
}

fn is_note(file: &str) -> bool {
    let lower = file.to_lowercase();
    has_extension(Path::new(&lower), &["md"])
        && (lower.starts_with("docs/") || lower.contains("/docs/"))
}

fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extensions.contains(&extension.to_lowercase().as_str()))
}

fn in_media_folder(file: &str) -> bool {
    file.split(['/', '\\'])
        .any(|folder| MEDIA_FOLDERS.contains(&folder.to_lowercase().as_str()))
}

fn is_media(file: &str) -> bool {
    in_media_folder(file) && has_extension(Path::new(file), &MEDIA_EXTENSIONS)
}

fn media_file(project: &str, path: &Path) -> MediaFile {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let kind = if has_extension(path, &["gif"]) {
        "gif"
    } else if has_extension(path, &["mp4"]) {
        "video"
    } else {
        "image"
    };
    MediaFile {
        project: project.to_owned(),
        path: path.display().to_string(),
        kind: kind.to_owned(),
        why: format!("{project}: {name}"),
    }
}

/// Rendered files in the sample folders (two levels deep) and loose GIFs in `target/`, with
/// their modification times. Renders there are often not committed.
fn sample_files(repo: &Path) -> Vec<(PathBuf, SystemTime)> {
    let mut found = Vec::new();
    let mut folders: Vec<PathBuf> = MEDIA_FOLDERS.iter().map(|name| repo.join(name)).collect();
    folders.push(repo.join("target"));
    let mut depth_two = Vec::new();
    for folder in &folders {
        let Ok(entries) = std::fs::read_dir(folder) else {
            continue;
        };
        let in_target = folder.ends_with("target");
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() && !in_target {
                depth_two.push(path);
            } else if meta.is_file()
                && has_extension(
                    &path,
                    if in_target {
                        &["gif"]
                    } else {
                        &MEDIA_EXTENSIONS
                    },
                )
                && let Ok(modified) = meta.modified()
            {
                found.push((path, modified));
            }
        }
    }
    for folder in depth_two {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(meta) = entry.metadata()
                && meta.is_file()
                && has_extension(&path, &MEDIA_EXTENSIONS)
                && let Ok(modified) = meta.modified()
            {
                found.push((path, modified));
            }
        }
    }
    found
}

fn recent_media(repo: &Path, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<PathBuf> {
    let (from, to): (SystemTime, SystemTime) = (from.into(), to.into());
    let mut files: Vec<(PathBuf, SystemTime)> = sample_files(repo)
        .into_iter()
        .filter(|(_, modified)| *modified >= from && *modified < to)
        .collect();
    files.sort_by_key(|(_, modified)| std::cmp::Reverse(*modified));
    files.into_iter().map(|(path, _)| path).take(6).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_keeps_subjects_bodies_files_and_counts() {
        let log = "\u{1e}Add GIF export\u{1f}Renders 4 s of animation in 0.93 s.\u{1d}\n12\t3\tsamples/flow.gif\n4\t0\tdocs/next.md\n\
                   \u{1e}Fix typo\u{1f}\u{1d}\n1\t1\tREADME.md\n";
        let commits = parse(log);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].subject, "Add GIF export");
        assert_eq!(commits[0].files, ["samples/flow.gif", "docs/next.md"]);
        assert_eq!(
            (commits[0].added, commits[0].removed),
            (4, 0),
            "a render is not work in lines"
        );
        assert!(is_media(&commits[0].files[0]) && is_note(&commits[0].files[1]));
        assert!(!is_media("ui/src/logo.png"), "an icon is not a result");
    }

    #[test]
    fn numbers_come_from_sentences_with_a_unit_or_a_count() {
        let text = "## 3 results\n- 8 of 9 first-try passes on the agent test.\n\n\
                    Rendered 4 s of animation\nin 0.93 s. Nice.\n| 1 | 2 |\nversion 2\n\n\
                    list is about 1,650 characters wrapped mid-way\n";
        assert_eq!(
            numbers_in(text),
            [
                "8 of 9 first-try passes on the agent test",
                "Rendered 4 s of animation in 0.93 s"
            ]
        );
    }

    #[test]
    fn a_line_with_a_path_a_secret_or_a_never_term_is_dropped_not_half_kept() {
        let never = NeverMention::new(["acme".to_owned()]);
        assert_eq!(clean_line("Cut 40% of calls at Acme", &never), None);
        assert_eq!(
            clean_line("Moved C:\\Users\\vishu\\x to 3 files", &never),
            None
        );
        assert_eq!(
            clean_line("Cut 40% of calls", &never).as_deref(),
            Some("Cut 40% of calls")
        );
    }
}
