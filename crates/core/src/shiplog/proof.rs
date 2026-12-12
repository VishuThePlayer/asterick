//! The proof picture of a "measured" post: when the writer's number is one a screen of the app or
//! a benchmark doc in one of his repos shows, that is the post's picture. A post that cannot be
//! proved goes without one rather than with a picture that does not show the number.
//! Nothing is captured that holds a secret, a never-mention term or a local path.

use std::path::{Path, PathBuf};

use super::shots::{self, Screen};
use crate::store::{MediaFile, Store};

/// Lines of a doc shown in the picture, around the number.
const EXCERPT_LINES: usize = 36;
const MAX_DOC_BYTES: u64 = 400_000;

/// Benchmark and measurement docs of a repo: `docs/**/*benchmark*.md` and `docs/benchmarks/*.md`,
/// two folders deep.
fn docs_of(repo: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut folders = vec![(repo.join("docs"), 0_u8)];
    while let Some((folder, depth)) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && depth < 2 {
                folders.push((path, depth + 1));
                continue;
            }
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default()
                .to_lowercase();
            let in_benchmarks = path
                .parent()
                .and_then(|dir| dir.file_name())
                .is_some_and(|dir| dir.to_string_lossy().to_lowercase().contains("benchmark"));
            let small = entry
                .metadata()
                .is_ok_and(|meta| meta.len() <= MAX_DOC_BYTES);
            if small
                && Path::new(&name).extension().is_some_and(|ext| ext == "md")
                && (name.contains("benchmark") || in_benchmarks)
            {
                found.push(path);
            }
        }
    }
    found.sort();
    found
}

/// The part of `doc` around the first line that shows `number`: its block, with the nearest
/// heading above, at most [`EXCERPT_LINES`] lines.
#[must_use]
pub fn excerpt(doc: &str, number: &str) -> Option<String> {
    let lines: Vec<&str> = doc.lines().collect();
    let at = lines
        .iter()
        .position(|line| shots::numbers_in(line).iter().any(|n| n == number))?;
    let mut start = at;
    while start > 0 && !lines[start - 1].trim().is_empty() {
        start -= 1;
    }
    let mut end = at;
    while end + 1 < lines.len() && !lines[end + 1].trim().is_empty() {
        end += 1;
    }
    let mut shown: Vec<&str> = Vec::new();
    if let Some(heading) = lines[..start]
        .iter()
        .rev()
        .find(|line| line.starts_with('#'))
    {
        shown.push(heading);
        shown.push("");
    }
    shown.extend(&lines[start..=end]);
    shown.truncate(EXCERPT_LINES);
    Some(shown.join("\n"))
}

/// A picture that shows the numbers of `text`, when one exists; `name` is its file's name.
pub async fn find(store: &Store, name: &str, text: &str) -> Option<MediaFile> {
    let config = shots::published()?;
    let numbers = shots::numbers_in(text);
    let first = numbers.first()?.clone();
    let never = store.never_mention().await.ok()?;
    let mut file = None;
    for project in store.projects().await.ok()? {
        let Some(repo) = project.repo_path.as_deref().map(Path::new) else {
            continue;
        };
        for doc in docs_of(repo) {
            let Ok(body) = std::fs::read_to_string(&doc) else {
                continue;
            };
            if shots::missing_number(&body, &numbers).is_some() {
                continue;
            }
            let Some(shown) = excerpt(&body, &first) else {
                continue;
            };
            let title = doc
                .file_name()
                .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
            match shots::capture_text(config, &title, &shown, name, &never, &project.name).await {
                Ok(done) => {
                    file = Some(done);
                    break;
                }
                Err(error) => {
                    tracing::info!(%error, doc = %doc.display(), "no proof picture from this doc");
                }
            }
        }
        if file.is_some() {
            break;
        }
    }
    if file.is_none() && shots::screen_for(text) == Some(Screen::Routing) {
        match shots::capture_showing(config, Screen::Routing, name, &never, &numbers).await {
            Ok(done) => file = Some(done),
            Err(error) => tracing::info!(%error, "no proof picture from the providers screen"),
        }
    }
    file
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_excerpt_is_the_block_around_the_number_with_its_heading() {
        let doc = "# Models\n\n## Speed\n\n| Model | tok/s |\n|---|---|\n| GLM | 32 |\n| Other | 12 |\n\nNotes.";
        let shown = excerpt(doc, "32").unwrap();
        assert!(shown.starts_with("## Speed"));
        assert!(shown.contains("| GLM | 32 |"));
        assert!(!shown.contains("Notes."));
        assert_eq!(excerpt(doc, "99"), None);
    }
}
