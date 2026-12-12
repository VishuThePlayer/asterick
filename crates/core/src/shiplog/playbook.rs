//! The playbook of how Claude wrote his project posts (`docs/voice/claude-build-posts.md`): one
//! section per post with the date, the material it was given, the final text, the format and why,
//! the checks it passed and, later, its views at 2 h and 24 h. When these posts move to other
//! models, the writer reads this file first as worked examples, whatever model it is.

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Where the playbook lives, from the folder the server runs in.
pub const PATH: &str = "docs/voice/claude-build-posts.md";
const HEADER: &str = "# How Claude wrote his project posts\n\nOne section per post, newest last. Each says what the writer was given, what it wrote and why, which checks it passed, and how the post did. Read this before writing a project post: the shapes that worked are worked examples, the words are not to be copied.\n";
/// Examples shown to the writer.
const EXAMPLES: usize = 4;
const PENDING: &str = "not yet";

static FILE: OnceLock<PathBuf> = OnceLock::new();

/// Turns the playbook on, at `path`. Until then nothing is written or read, so tests leave the
/// repo alone.
pub fn publish(path: PathBuf) {
    let _ = FILE.set(path);
}

#[must_use]
pub fn published() -> Option<&'static Path> {
    FILE.get().map(PathBuf::as_path)
}

/// One post to record.
pub struct Entry<'a> {
    pub draft: i64,
    /// The local date, `2026-12-12`.
    pub date: &'a str,
    pub title: &'a str,
    pub material: &'a str,
    /// The file that goes with it (`screenshot: Asterick: the autopilot's timeline`), if any.
    pub picture: Option<&'a str>,
    pub format: &'a str,
    pub why: &'a str,
    pub checks: &'a [String],
    pub text: &'a str,
}

/// Adds one post to the end of the playbook, creating the file with its header first.
///
/// # Errors
/// The file or its folder could not be written.
pub fn append(path: &Path, entry: &Entry<'_>) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let fresh = !path.exists();
    let mut section = String::new();
    if fresh {
        section.push_str(HEADER);
    }
    let _ = write!(
        section,
        "\n## {}: {}\n<!-- draft:{} -->\n- Written by: Claude, through Relay (the shiplog route)\n- Material given:\n",
        entry.date,
        entry.title.replace('\n', " "),
        entry.draft
    );
    for line in entry
        .material
        .lines()
        .filter(|line| !line.trim().is_empty())
    {
        let _ = writeln!(section, "  - {}", line.trim().trim_start_matches("- "));
    }
    let _ = writeln!(
        section,
        "- Picture: {}\n- Format: {}. Why: {}\n- Checks passed: {}\n- Views at 2 h: {PENDING}, at 24 h: {PENDING}\n\nFinal text:\n",
        entry.picture.unwrap_or("none"),
        entry.format,
        if entry.why.trim().is_empty() {
            "the writer gave no reason"
        } else {
            entry.why.trim()
        },
        entry.checks.join("; ")
    );
    for line in entry.text.lines() {
        let _ = writeln!(section, "> {line}");
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    file.write_all(section.as_bytes())
}

/// The last few posts as worked examples for the writer: their format, why, how they did and the
/// text. Empty when there is no playbook yet.
#[must_use]
pub fn examples(path: &Path) -> String {
    let Ok(text) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let sections: Vec<&str> = text.split("\n## ").skip(1).collect();
    let mut out = String::new();
    for section in sections.iter().rev().take(EXAMPLES).rev() {
        let line = |prefix: &str| {
            section
                .lines()
                .find_map(|line| line.strip_prefix(prefix))
                .unwrap_or_default()
        };
        let post: Vec<&str> = section
            .lines()
            .filter_map(|line| line.strip_prefix("> "))
            .collect();
        if post.is_empty() {
            continue;
        }
        let _ = write!(
            out,
            "\n- {} ({}; {}):\n  \"{}\"",
            line("- Format: ")
                .split(". Why:")
                .next()
                .unwrap_or_default(),
            line("- Picture: "),
            line("- Views at 2 h: "),
            post.join("\n  ")
        );
    }
    if out.is_empty() {
        out
    } else {
        format!(
            "\n\n## How project posts were written before (worked examples from docs/voice/claude-build-posts.md: copy the shape, never the words)\n{out}\n"
        )
    }
}

/// The draft ids whose views are still to come.
#[must_use]
pub fn pending(path: &Path) -> Vec<i64> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    let mut current = None;
    for line in text.lines() {
        if let Some(id) = line
            .strip_prefix("<!-- draft:")
            .and_then(|rest| rest.strip_suffix(" -->"))
        {
            current = id.parse::<i64>().ok();
        } else if line.starts_with("- Views at 2 h: ")
            && line.contains(PENDING)
            && let Some(id) = current
        {
            ids.push(id);
        }
    }
    ids
}

/// Fills in the views of one draft's section, leaving any that are still to come as they were.
///
/// # Errors
/// The file could not be read or written.
pub fn settle(
    path: &Path,
    draft: i64,
    (early, day): (Option<i64>, Option<i64>),
) -> std::io::Result<()> {
    let text = std::fs::read_to_string(path)?;
    let marker = format!("<!-- draft:{draft} -->");
    let mut inside = false;
    let shown = |views: Option<i64>| views.map_or_else(|| PENDING.to_owned(), |v| v.to_string());
    let lines: Vec<String> = text
        .lines()
        .map(|line| {
            if line.starts_with("<!-- draft:") {
                inside = line == marker;
            }
            if inside && line.starts_with("- Views at 2 h: ") {
                format!("- Views at 2 h: {}, at 24 h: {}", shown(early), shown(day))
            } else {
                line.to_owned()
            }
        })
        .collect();
    std::fs::write(path, lines.join("\n") + "\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_post_is_recorded_shown_as_an_example_and_given_its_views_later() {
        let dir = std::env::temp_dir().join(format!("asterick-playbook-{}", std::process::id()));
        let path = dir.join("claude-build-posts.md");
        let _ = std::fs::remove_dir_all(&dir);
        let checks = vec!["house rules".to_owned(), "claims verified".to_owned()];
        append(
            &path,
            &Entry {
                draft: 7,
                date: "2026-12-12",
                title: "Asterick: the system prompt",
                material: "- Measured in Asterick: 1,155 tokens",
                picture: Some("screenshot: the autopilot's timeline"),
                format: "measured",
                why: "one number first",
                checks: &checks,
                text: "Asterick's system prompt is 1,155 tokens.\nWhat is yours?",
            },
        )
        .unwrap();
        assert_eq!(pending(&path), [7]);
        assert!(examples(&path).contains("Asterick's system prompt is 1,155 tokens."));
        settle(&path, 7, (Some(31), None)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("- Views at 2 h: 31, at 24 h: not yet"));
        assert_eq!(pending(&path), [7]);
        settle(&path, 7, (Some(31), Some(120))).unwrap();
        assert_eq!(pending(&path), Vec::<i64>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
