//! Gathers a stretch of his work per project: the commits (subject, body numbers, line counts),
//! numbers from the design notes written in it, and media files from the repo's sample folders.
//!
//! Everything kept is scrubbed: no local path, secret or never-mention term survives, and a line
//! that held one is dropped rather than half-kept. File names are read only to find notes and
//! media.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use chrono::{DateTime, FixedOffset, Utc};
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
/// Numbers from design notes, after the commits' own: notes talk about plans as often as results.
const MAX_DOC_NUMBERS: usize = 2;
/// Notes whose numbers are about the work on the work, not the project: plans, reviews, reports
/// and test write-ups.
const META_NOTES: [&str; 4] = ["plan", "review", "report", "test"];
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
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Work {
    pub project: String,
    /// The project's one line, in his words.
    pub summary: String,
    pub changes: Vec<Change>,
    /// Sentences with a number in them, from commit messages first and design notes after.
    pub numbers: Vec<String>,
    pub media: Vec<MediaFile>,
    /// Sentences where a number moved: "427 to 656 tok/s", "from 40 s to 12 s".
    pub before_after: Vec<String>,
    /// What was wrong before, from the commit bodies: "the prompt was 4,000 tokens".
    pub problems: Vec<String>,
    /// The day in one line: how many commits, from when to when, and the same thing fixed again.
    pub day: Option<String>,
    /// The project has a public page a screenshot can show.
    pub pageable: bool,
}

/// The most before-and-after lines and problems a stretch keeps.
const MAX_MOVES: usize = 3;
const MAX_PROBLEMS: usize = 2;
/// Subjects sharing their first three content words this often are one thing fixed again.
const SAME_THING: usize = 3;

/// Two numbers of the same unit joined by "to", "from ... to", "was" or an arrow.
static BEFORE_AFTER: LazyLock<Option<Regex>> = LazyLock::new(|| {
    let unit = r"(?:%|x|ms|s|sec|seconds?|minutes?|min|hours?|h|days?|mb|kb|gb|fps|tok/s|t/s|tokens?|calls?|requests?|lines?|tests?|steps?|frames?)";
    Regex::new(&format!(
        r"(?i)\b\d[\d,.]*\s?({unit})?[,\s]*(?:to|was|->|\u{{2192}}|=>)\s*\d[\d,.]*\s?({unit})\b"
    ))
    .ok()
});

/// Words a sentence about what went wrong uses.
static TROUBLE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:was|used to|broke|broken|failed|fails|slow|stuck|instead of|because)\b").ok()
});

/// Whether a sentence moves a number: both sides of the same unit, or the first side bare.
#[must_use]
pub fn is_before_after(sentence: &str) -> bool {
    BEFORE_AFTER.as_ref().is_some_and(|regex| {
        regex.captures_iter(sentence).any(|found| {
            match (found.get(1), found.get(2)) {
                (Some(first), Some(second)) => {
                    first.as_str().eq_ignore_ascii_case(second.as_str())
                        || first.as_str().trim_end_matches('s')
                            == second.as_str().trim_end_matches('s')
                }
                (None, Some(_)) => true,
                _ => false,
            }
        })
    })
}

/// The first sentence of a commit body that says what was wrong.
#[must_use]
pub fn problem_in(body: &str) -> Option<String> {
    let trouble = TROUBLE.as_ref()?;
    body.split(['\n', '.'])
        .map(str::trim)
        .filter(|sentence| (4..=40).contains(&sentence.split_whitespace().count()))
        .find(|sentence| !sentence.contains('`') && trouble.is_match(sentence))
        .map(str::to_owned)
}

/// Words too common to say what a commit is about.
const STOP: [&str; 12] = [
    "the", "a", "an", "to", "of", "in", "on", "and", "for", "with", "fix", "fixes",
];

fn content_words(subject: &str) -> Vec<String> {
    subject
        .split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|word| !word.is_empty() && !STOP.contains(&word.as_str()))
        .take(3)
        .collect()
}

/// The day in one line: the commit count, the first and last commit time, and "the same thing
/// fixed N times" when three or more subjects share their first three content words.
#[must_use]
pub fn day_line(project: &str, subjects: &[String], times: &[DateTime<FixedOffset>]) -> Option<String> {
    if subjects.is_empty() {
        return None;
    }
    let mut line = format!(
        "{project}: {} commit{}",
        subjects.len(),
        if subjects.len() == 1 { "" } else { "s" }
    );
    if let (Some(first), Some(last)) = (times.iter().min(), times.iter().max())
        && first != last
    {
        let _ = write!(
            line,
            ", the first at {} and the last at {}",
            first.format("%H:%M"),
            last.format("%H:%M")
        );
    }
    let mut groups: Vec<(Vec<String>, usize)> = Vec::new();
    for subject in subjects {
        let words = content_words(subject);
        if words.len() < 3 {
            continue;
        }
        match groups.iter_mut().find(|(known, _)| *known == words) {
            Some((_, count)) => *count += 1,
            None => groups.push((words, 1)),
        }
    }
    if let Some((words, count)) = groups
        .iter()
        .filter(|(_, count)| *count >= SAME_THING)
        .max_by_key(|(_, count)| *count)
    {
        let _ = write!(
            line,
            ", the same thing ({}) fixed {count} times",
            words.join(" ")
        );
    }
    Some(line)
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
    let mut before_after = Vec::new();
    let mut times = Vec::new();
    for commit in commits
        .iter()
        .filter(|commit| commit.committed_at >= from && commit.committed_at < to)
    {
        let Some(subject) = clean_line(&commit.subject, never) else {
            continue;
        };
        times.push(commit.committed_at.fixed_offset());
        sort_numbers(&subject, never, (&mut numbers, &mut before_after), MAX_NUMBERS);
        changes.push(Change {
            subject,
            added: commit.added,
            removed: commit.removed,
        });
    }
    let subjects: Vec<String> = changes.iter().map(|change: &Change| change.subject.clone()).collect();
    Work {
        project: project.name.clone(),
        summary: project.summary.clone(),
        day: day_line(&project.name, &subjects, &times),
        changes,
        numbers,
        media: Vec::new(),
        before_after,
        problems: Vec::new(),
        pageable: pageable(project),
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
            "--pretty=format:%x1e%s%x1f%b%x1f%aI%x1d".to_owned(),
            "--numstat".to_owned(),
        ],
    )
    .await?;
    let commits = parse(&log);
    let mut numbers = Vec::new();
    let mut before_after = Vec::new();
    let mut problems = Vec::new();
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
        // A blank line keeps the subject from running into the body's first sentence.
        let text = format!("{}\n\n{}", commit.subject, commit.body);
        sort_numbers(&text, never, (&mut numbers, &mut before_after), usize::MAX);
        note_problem(&commit.body, never, &mut problems);
        for file in &commit.files {
            if is_note(file) && !is_meta_note(file) && !docs.contains(file) {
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
        let mut from_docs = 0;
        for line in numbers_in(&added) {
            if numbers.len() >= MAX_NUMBERS || from_docs >= MAX_DOC_NUMBERS {
                break;
            }
            if let Some(line) = clean_line(&line, never)
                && !numbers.contains(&line)
            {
                numbers.push(line);
                from_docs += 1;
            }
        }
    }
    numbers.truncate(MAX_NUMBERS);
    for file in recent_media(repo, from, to) {
        if !media.iter().any(|item| Path::new(&item.path) == file) {
            media.push(media_file(&project.name, &file));
        }
    }
    let subjects: Vec<String> = changes.iter().map(|change| change.subject.clone()).collect();
    let times: Vec<DateTime<FixedOffset>> = commits.iter().filter_map(|commit| commit.at).collect();
    Ok(Work {
        project: project.name.clone(),
        summary: project.summary.clone(),
        day: day_line(&project.name, &subjects, &times),
        changes,
        numbers,
        media,
        before_after,
        problems,
        pageable: pageable(project),
    })
}

/// The numbered sentences of `text`, scrubbed: a number that moved is a before and after, the
/// rest are measurements, at most `max_numbers` of them.
fn sort_numbers(
    text: &str,
    never: &NeverMention,
    (numbers, before_after): (&mut Vec<String>, &mut Vec<String>),
    max_numbers: usize,
) {
    for line in numbers_in(text) {
        let Some(line) = clean_line(&line, never) else {
            continue;
        };
        if is_before_after(&line) {
            if !before_after.contains(&line) && before_after.len() < MAX_MOVES {
                before_after.push(line);
            }
        } else if !numbers.contains(&line) && numbers.len() < max_numbers {
            numbers.push(line);
        }
    }
}

/// Keeps what a commit body says was wrong, scrubbed, up to [`MAX_PROBLEMS`].
fn note_problem(body: &str, never: &NeverMention, problems: &mut Vec<String>) {
    if problems.len() < MAX_PROBLEMS
        && let Some(problem) = problem_in(body).and_then(|line| clean_line(&line, never))
        && !problems.contains(&problem)
    {
        problems.push(problem);
    }
}

/// Whether a screenshot of the project's public page can be had.
fn pageable(project: &Project) -> bool {
    super::capture::page_of(
        project.link.as_deref(),
        project.github_repo.as_deref(),
        project.is_private,
    )
    .is_some()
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
    /// When it was written, when the log said.
    at: Option<DateTime<FixedOffset>>,
    files: Vec<String>,
    added: i64,
    removed: i64,
}

fn parse(log: &str) -> Vec<Raw> {
    log.split(RECORD)
        .filter(|record| !record.trim().is_empty())
        .filter_map(|record| {
            let (head, stat) = record.split_once(END)?;
            let (subject, rest) = head.split_once(FIELD).unwrap_or((head, ""));
            // The author time comes last, after the body, when the log was asked for it.
            let (body, at) = match rest.rsplit_once(FIELD) {
                Some((body, at)) => (body, DateTime::parse_from_rfc3339(at.trim()).ok()),
                None => (rest, None),
            };
            let mut raw = Raw {
                subject: subject.trim().to_owned(),
                body: body.trim().to_owned(),
                at,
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
        r"(?i)\b\d+(?:[.,]\d+)?\s?k?\s?(?:%|x\b|×|ms\b|s\b|sec|seconds?|minutes?|min\b|hours?|h\b|days?|mb\b|kb\b|gb\b|fps|k\b|views|tok/s|t/s|tokens per second|tokens?|calls?|requests?|lines?|tests?|models?|of \d+|times|steps?|frames?|commits?|posts?|replies)",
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
    for (item, paragraph) in paragraphs(text) {
        for sentence in paragraph.split_inclusive(". ") {
            let sentence = sentence.trim().trim_end_matches('.').trim();
            // A sentence starts with a capital, a number or a name like "llama.cpp"; a fragment
            // of one is no fact. A list item may start in lowercase.
            let starts_well = item
                || sentence.split_whitespace().next().is_some_and(|first| {
                    first.starts_with(|c: char| c.is_uppercase() || c.is_ascii_digit())
                        || first.trim_end_matches([',', ':']).contains(['.', '-'])
                });
            if !starts_well || sentence.contains('`') {
                continue;
            }
            // Too long to be one fact: its clauses may each be one.
            let parts: Vec<&str> = if sentence.split_whitespace().count() > 40 {
                sentence.split([':', ';']).map(str::trim).collect()
            } else {
                vec![sentence]
            };
            for part in parts {
                if (4..=40).contains(&part.split_whitespace().count()) && has_number(number, part) {
                    found.push(part.to_owned());
                }
            }
        }
    }
    found
}

/// Whether `text` has a number with a unit, as a number of its own: the "8" of "UTF-8 call
/// bodies" is part of a name.
fn has_number(number: &Regex, text: &str) -> bool {
    number.find_iter(text).any(|found| {
        !text[..found.start()]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_alphabetic() || c == '-')
    })
}

/// Prose joined back into paragraphs, since notes wrap their lines: a list item, a blank line,
/// a heading, a table or code starts a new one, and the last three are left out.
/// Each paragraph says whether it is a list item.
fn paragraphs(text: &str) -> Vec<(bool, String)> {
    let mut list = Vec::new();
    let mut current = String::new();
    let mut current_item = false;
    let mut in_code = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("```") {
            in_code = !in_code;
            list.push((current_item, std::mem::take(&mut current)));
            continue;
        }
        let skip = in_code
            || line.starts_with('#')
            || line.starts_with('|')
            || line.contains("::")
            || line.contains("();");
        let item = line.starts_with("- ") || line.starts_with("* ") || line.starts_with("> ");
        if skip || line.is_empty() || item {
            list.push((current_item, std::mem::take(&mut current)));
            current_item = item;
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
    list.push((current_item, current));
    list.retain(|(_, paragraph)| !paragraph.is_empty());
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
    Some(cut(&scrubbed, MAX_LINE_CHARS))
}

/// `line` at most `max` characters long, cut at a word and never inside a number or between a
/// number and its unit: "in about 350 ms" loses the whole "350 ms", not the "0 ms".
fn cut(line: &str, max: usize) -> String {
    if line.chars().count() <= max {
        return line.to_owned();
    }
    let head: String = line.chars().take(max + 1).collect();
    let mut words: Vec<&str> = head.split_whitespace().collect();
    // The last word was cut by the limit, unless the limit fell on a space.
    if !head.ends_with(char::is_whitespace) {
        words.pop();
    }
    while words
        .last()
        .is_some_and(|word| word.contains(|c: char| c.is_ascii_digit()))
    {
        words.pop();
    }
    words
        .join(" ")
        .trim_end_matches([',', ';', ':', '(', '-', ' '])
        .to_owned()
}

fn is_meta_note(file: &str) -> bool {
    let lower = file.to_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or(&lower);
    META_NOTES.iter().any(|word| name.contains(word))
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
    fn a_before_and_after_is_one_fact() {
        for moved in [
            "Decode went from 427 to 656 tok/s on the same laptop",
            "Drafts from 40 s to 12 s",
            "The system prompt is 1,155 tokens, was 4,000 tokens",
            "Startup 240 s \u{2192} 81 s",
        ] {
            assert!(is_before_after(moved), "{moved}");
        }
        for not in [
            "Rendered 4 s of animation in 0.93 s",
            "8 of 9 first-try passes",
            "went from 3 tests to 40 s of runtime",
        ] {
            assert!(!is_before_after(not), "{not}");
        }
        let log = "\u{1e}Speed up decode\u{1f}Decode went from 427 to 656 tok/s on the same laptop.\u{1f}2026-12-11T09:10:00+05:30\u{1d}\n40\t2\tsrc/a.rs\n";
        let commits = parse(log);
        assert_eq!(commits[0].body, "Decode went from 427 to 656 tok/s on the same laptop.");
        assert!(commits[0].at.is_some());
    }

    #[test]
    fn the_problem_comes_from_the_commit_body() {
        assert_eq!(
            problem_in("Cut the prompt.\nEvery draft was slow because the prompt held every rule. Now it is short."),
            Some("Every draft was slow because the prompt held every rule".to_owned())
        );
        assert_eq!(problem_in("Adds a settings page. Two new toggles."), None);
        let at = |time: &str| DateTime::parse_from_rfc3339(time).unwrap();
        let subjects: Vec<String> = [
            "Fix the reply route timeout",
            "fix: the reply route timeout again",
            "Fix reply route timeout for real",
            "Add a page",
        ]
        .map(str::to_owned)
        .to_vec();
        let day = day_line(
            "Asterick",
            &subjects,
            &[at("2026-12-11T09:10:00+05:30"), at("2026-12-11T23:40:00+05:30")],
        )
        .unwrap();
        assert_eq!(
            day,
            "Asterick: 4 commits, the first at 09:10 and the last at 23:40, the same thing (reply route timeout) fixed 3 times"
        );
    }

    #[test]
    fn a_line_is_never_cut_inside_a_number() {
        // The limit falls inside "350", as it did on R6's line.
        let line = format!(
            "{}abcd crossed the lockup twice in about 350 ms and then recovered",
            "word ".repeat(28).trim_end()
        );
        assert_eq!(&line[176..180], "t 35");
        let kept = cut(&line, 180);
        assert!(kept.chars().count() <= 180);
        assert!(kept.ends_with("in about"), "{kept}");
        assert_eq!(cut("short 350 ms line", 180), "short 350 ms line");
        // A cut that falls right after a number backs off to before it.
        assert_eq!(cut("it took 350 ms", 11), "it took");
        assert_eq!(cut("it took 350 ms", 12), "it took");
    }

    #[test]
    fn tok_per_second_is_collected() {
        // The bodies of fb3badf and 872200e.
        let body = "GLM preset: more experts on the GPU\n\n\
                    Measured on this laptop with llama-bench (pp2048 / tg128):\n\
                    - before: --n-cpu-moe 21, 24 threads, ubatch 512 -> 427 / 31.9 tok/s\n\
                    - tried:  --n-cpu-moe 18, 8 threads, ubatch 1024 -> 656 / 37.8 tok/s\n\
                    Shipped with 19 CPU expert layers to keep VRAM headroom for the 16K KV\n\
                    cache: the live server loads in 81 s (was ~3 min), uses 11.7/12.2 GB,\n\
                    and read a 6.4K-token prompt at 804 tok/s; GPU peaked at 65 C.\n\n\
                    The X Manager's state brief was glued to the system prompt. llama.cpp reuses its\n\
                    KV cache only for the unchanged prefix, so every turn re-read the whole\n\
                    conversation (up to ~14K tokens, ~15 s at ~950 tok/s).";
        let found = numbers_in(body);
        for wanted in [
            "427 / 31.9 tok/s",
            "656 / 37.8 tok/s",
            "loads in 81 s (was ~3 min)",
            "~14K tokens, ~15 s",
        ] {
            assert!(
                found.iter().any(|line| line.contains(wanted)),
                "{wanted}: {found:?}"
            );
        }
        assert_eq!(
            numbers_in("Went from 427 to 656 tok/s on the laptop"),
            ["Went from 427 to 656 tok/s on the laptop"]
        );
        // The subject is its own line, not the start of the body's first sentence.
        assert!(!found.iter().any(|line| line.starts_with("GLM preset")));
    }

    #[test]
    fn utf_8_is_not_eight_calls() {
        assert_eq!(
            numbers_in("Relay now sends UTF-8 call bodies to the server"),
            Vec::<String>::new()
        );
        assert_eq!(
            numbers_in("Relay now makes 8 calls where it made 20"),
            ["Relay now makes 8 calls where it made 20"]
        );
    }

    #[test]
    fn plans_reviews_reports_and_tests_give_no_numbers() {
        for note in [
            "docs/design/bip-test-plan.md",
            "docs/design/pipeline-review.md",
            "docs/REPORT-12.md",
            "docs/design/overnight-tests-e2e.md",
        ] {
            assert!(is_meta_note(note), "{note}");
        }
        assert!(!is_meta_note("docs/design/relay-queue.md"));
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
