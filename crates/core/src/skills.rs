//! Skills: Markdown playbooks the agent reads when a task matches. No code.
//!
//! A skill is a file with frontmatter, or a folder holding `SKILL.md` and reference files.
//! The library scans the roots for frontmatter only; bodies are read from disk when asked for,
//! so a file edited by hand shows up on the next run. Nothing the model sends is joined into a
//! path: names and files are looked up in what the scan found.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{PoisonError, RwLock};

use serde::Serialize;

use crate::context::estimate_chars;

const BODY_LIMIT: usize = 6_000;
const MAX_FILES: usize = 6;
const NAME_LIMITS: std::ops::RangeInclusive<usize> = 3..=40;
const DESCRIPTION_LIMITS: std::ops::RangeInclusive<usize> = 20..=160;
const WHEN_LIMIT: usize = 160;
/// Skill lines in a system prompt, the "and N more" tail included; the heading is extra.
pub const INDEX_LINES: usize = 12;
const INDEX_LINE_CHARS: usize = 200;
/// The tool that reads a skill; the context renderer keeps its newest result whole.
pub const READ_SKILL: &str = "read_skill";
/// The name `read_skill` answers with the whole list.
pub const INDEX_NAME: &str = "index";
const FOLDER_BODY: &str = "SKILL.md";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SkillMeta {
    pub name: String,
    pub description: String,
    pub when_to_use: String,
    /// `core`, `x` or `jobs`.
    pub ability: String,
    pub version: u32,
    /// Reference file names, no paths.
    pub files: Vec<String>,
    pub warnings: Vec<String>,
    /// What the body costs in context, by the estimator the context renderer uses.
    pub tokens: u32,
}

/// A directory skills are read from. `ability` is what a skill without its own `ability` key
/// belongs to; a flat root holds single files only.
#[derive(Debug, Clone)]
pub struct SkillRoot {
    pub dir: PathBuf,
    pub ability: &'static str,
    pub flat_only: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum SkillError {
    #[error("no skill named {0}")]
    Unknown(String),
    #[error("skill {skill} has no file {file}")]
    UnknownFile { skill: String, file: String },
    #[error("cannot read {0}: {1}")]
    Io(String, std::io::Error),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    meta: SkillMeta,
    /// The file holding the body.
    body: PathBuf,
    /// The folder holding reference files, for folder skills.
    folder: Option<PathBuf>,
}

pub struct SkillLibrary {
    roots: Vec<SkillRoot>,
    entries: RwLock<Vec<Entry>>,
}

impl SkillLibrary {
    #[must_use]
    pub fn open(roots: Vec<SkillRoot>) -> Self {
        let entries = scan(&roots);
        Self {
            roots,
            entries: RwLock::new(entries),
        }
    }

    /// A library with nothing in it, for callers that run without skills.
    #[must_use]
    pub fn empty() -> Self {
        Self::open(Vec::new())
    }

    /// Scans the roots again. Returns whether anything changed.
    pub fn refresh(&self) -> bool {
        let scanned = scan(&self.roots);
        let mut entries = self.entries.write().unwrap_or_else(PoisonError::into_inner);
        let changed = *entries != scanned;
        *entries = scanned;
        changed
    }

    /// Skills an agent may see: core and its own ability. `None` sees all.
    #[must_use]
    pub fn visible(&self, ability: Option<&str>) -> Vec<SkillMeta> {
        let mut skills: Vec<SkillMeta> = self
            .entries
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(|entry| entry.meta.clone())
            .filter(|meta| ability.is_none_or(|own| meta.ability == "core" || meta.ability == own))
            .collect();
        skills.sort_by(|left, right| {
            rank(left, ability)
                .cmp(&rank(right, ability))
                .then_with(|| left.name.cmp(&right.name))
        });
        skills
    }

    /// The prompt text: a heading and at most [`INDEX_LINES`] lines, empty when there are no skills.
    #[must_use]
    pub fn index(&self, ability: Option<&str>) -> String {
        let skills = self.visible(ability);
        if skills.is_empty() {
            return String::new();
        }
        let mut lines =
            vec!["Skills. Call read_skill with a name before doing the task it covers.".to_owned()];
        let shown = if skills.len() > INDEX_LINES {
            INDEX_LINES - 1
        } else {
            skills.len()
        };
        lines.extend(skills.iter().take(shown).map(index_line));
        if shown < skills.len() {
            lines.push(format!(
                "and {} more: read_skill(\"{INDEX_NAME}\")",
                skills.len() - shown
            ));
        }
        lines.join("\n")
    }

    /// Every visible skill, one line each: what `read_skill("index")` answers.
    #[must_use]
    pub fn full_index(&self, ability: Option<&str>) -> String {
        self.visible(ability)
            .iter()
            .map(index_line)
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The body, or one reference file, under a one-line header. A file over the size limit is
    /// cut at it.
    pub fn read(&self, name: &str, file: Option<&str>) -> Result<String, SkillError> {
        let entry = self.entry(name)?;
        let (header, path) = match file {
            None => (
                format!(
                    "skill {} v{}, {}",
                    entry.meta.name,
                    entry.meta.version,
                    files_phrase(&entry.meta.files)
                ),
                entry.body.clone(),
            ),
            Some(file) => {
                let folder = entry
                    .folder
                    .as_ref()
                    .filter(|_| entry.meta.files.iter().any(|known| known == file))
                    .ok_or_else(|| SkillError::UnknownFile {
                        skill: name.to_owned(),
                        file: file.to_owned(),
                    })?;
                (
                    format!("skill {} file {file}", entry.meta.name),
                    folder.join(file),
                )
            }
        };
        let text = read_text(&path)?;
        let text = if file.is_none() {
            split_frontmatter(&text).1.to_owned()
        } else {
            text
        };
        Ok(format!("{header}\n{}", cut(text.trim(), BODY_LIMIT)))
    }

    /// The bodies of the named skills as one block for a stage prompt, which carries them so
    /// the stage needs no tool call. A missing skill is left out and the stage still runs.
    #[must_use]
    pub fn playbooks(&self, names: &[&str]) -> String {
        let mut block = String::new();
        for name in names {
            let Some(body) = self
                .entry(name)
                .ok()
                .and_then(|entry| read_text(&entry.body).ok())
            else {
                tracing::warn!(skill = name, "a stage skill is missing");
                continue;
            };
            write!(
                block,
                "\n\n## Playbook: {name}\n{}",
                cut(split_frontmatter(&body).1.trim(), BODY_LIMIT)
            )
            .ok();
        }
        block
    }

    fn entry(&self, name: &str) -> Result<Entry, SkillError> {
        self.entries
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .find(|entry| entry.meta.name == name)
            .cloned()
            .ok_or_else(|| SkillError::Unknown(name.to_owned()))
    }
}

fn rank(meta: &SkillMeta, own: Option<&str>) -> u8 {
    if own == Some(meta.ability.as_str()) {
        0
    } else if meta.ability == "core" {
        1
    } else {
        2
    }
}

fn index_line(meta: &SkillMeta) -> String {
    let mut line = format!(
        "- {}: {}",
        meta.name,
        meta.description.trim_end_matches('.')
    );
    line.push('.');
    if !meta.when_to_use.is_empty() {
        line.push_str(" Use when: ");
        line.push_str(meta.when_to_use.trim_end_matches('.'));
        line.push('.');
    }
    if line.chars().count() > INDEX_LINE_CHARS {
        line = line.chars().take(INDEX_LINE_CHARS - 1).collect();
        line.push('…');
    }
    line
}

fn files_phrase(files: &[String]) -> String {
    match files {
        [] => "no reference files".to_owned(),
        [one] => format!("1 reference file: {one}"),
        many => format!("{} reference files: {}", many.len(), many.join(", ")),
    }
}

fn cut(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

fn read_text(path: &Path) -> Result<String, SkillError> {
    std::fs::read_to_string(path).map_err(|error| SkillError::Io(path.display().to_string(), error))
}

/// The frontmatter lines and the body after them. A file without frontmatter has no keys.
fn split_frontmatter(text: &str) -> (Vec<(&str, &str)>, &str) {
    let Some(rest) = text
        .strip_prefix("---\r\n")
        .or_else(|| text.strip_prefix("---\n"))
    else {
        return (Vec::new(), text);
    };
    let mut keys = Vec::new();
    let mut consumed = 0;
    for line in rest.split_inclusive('\n') {
        consumed += line.len();
        let line = line.trim_end();
        if line == "---" {
            return (keys, &rest[consumed..]);
        }
        if let Some((key, value)) = line.split_once(':') {
            keys.push((key.trim(), value.trim()));
        }
    }
    (Vec::new(), text)
}

fn scan(roots: &[SkillRoot]) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    for root in roots {
        let Ok(listing) = std::fs::read_dir(&root.dir) else {
            tracing::debug!(dir = %root.dir.display(), "skills directory not readable");
            continue;
        };
        let mut paths: Vec<PathBuf> = listing
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .collect();
        paths.sort();
        for path in paths {
            let Some(entry) = load(root, &path) else {
                continue;
            };
            if entries
                .iter()
                .any(|known| known.meta.name == entry.meta.name)
            {
                tracing::warn!(
                    skill = entry.meta.name,
                    "a skill with this name is already loaded"
                );
                continue;
            }
            entries.push(entry);
        }
    }
    entries
}

fn load(root: &SkillRoot, path: &Path) -> Option<Entry> {
    let stem = path.file_stem()?.to_str()?;
    let (body, folder) = if path.is_dir() && !root.flat_only {
        (path.join(FOLDER_BODY), Some(path.to_path_buf()))
    } else if path.extension().is_some_and(|ext| ext == "md") && path.is_file() {
        (path.to_path_buf(), None)
    } else {
        return None;
    };
    let text = std::fs::read_to_string(&body).ok()?;
    let (keys, body_text) = split_frontmatter(&text);
    let get = |key: &str| {
        keys.iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| (*value).to_owned())
    };
    let mut warnings = Vec::new();
    let Some(name) = get("name") else {
        tracing::warn!(file = %body.display(), "skill skipped: no name in the frontmatter");
        return None;
    };
    if name != stem || !valid_name(&name) {
        tracing::warn!(file = %body.display(), name, "skill skipped: the name must be kebab-case and match its file");
        return None;
    }
    let description = get("description").unwrap_or_default();
    if !DESCRIPTION_LIMITS.contains(&description.chars().count()) {
        warnings.push(format!(
            "description should be {} to {} characters",
            DESCRIPTION_LIMITS.start(),
            DESCRIPTION_LIMITS.end()
        ));
    }
    let when_to_use = get("when_to_use").unwrap_or_default();
    if when_to_use.chars().count() > WHEN_LIMIT {
        warnings.push(format!("when_to_use is over {WHEN_LIMIT} characters"));
    } else if when_to_use.is_empty() && !root.flat_only {
        warnings.push("when_to_use is missing".to_owned());
    }
    let body_chars = body_text.trim().chars().count();
    if body_chars > BODY_LIMIT {
        warnings.push(format!(
            "body is over {BODY_LIMIT} characters and is cut when read"
        ));
    }
    let files = folder.as_deref().map(reference_files).unwrap_or_default();
    if files.len() > MAX_FILES {
        warnings.push(format!(
            "more than {MAX_FILES} reference files; the rest are ignored"
        ));
    }
    Some(Entry {
        meta: SkillMeta {
            name,
            description,
            when_to_use,
            ability: get("ability").unwrap_or_else(|| root.ability.to_owned()),
            version: get("version").and_then(|v| v.parse().ok()).unwrap_or(1),
            files: files.into_iter().take(MAX_FILES).collect(),
            warnings,
            tokens: estimate_chars(body_chars.min(BODY_LIMIT)),
        },
        body,
        folder,
    })
}

fn reference_files(folder: &Path) -> Vec<String> {
    let Ok(listing) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut files: Vec<String> = listing
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "md"))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name != FOLDER_BODY)
        .collect();
    files.sort();
    files
}

fn valid_name(name: &str) -> bool {
    NAME_LIMITS.contains(&name.len())
        && name != INDEX_NAME
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !name.starts_with('-')
        && !name.ends_with('-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, path: &str, text: &str) {
        let path = dir.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn library(dir: &Path) -> SkillLibrary {
        SkillLibrary::open(vec![
            SkillRoot {
                dir: dir.join("skills"),
                ability: "core",
                flat_only: false,
            },
            SkillRoot {
                dir: dir.join("jobs"),
                ability: "jobs",
                flat_only: true,
            },
        ])
    }

    fn fixture() -> (tempdir::Dir, SkillLibrary) {
        let dir = tempdir::Dir::new();
        write(
            &dir.0,
            "skills/x-threads/SKILL.md",
            "---\r\nname: x-threads\r\ndescription: Write a 3 to 6 post thread for X from one story.\r\nwhen_to_use: One post cannot carry the story.\r\nability: x\r\nversion: 2\r\n---\r\n1. Lead with the point.\r\n",
        );
        write(&dir.0, "skills/x-threads/hooks.md", "Opening lines.");
        write(
            &dir.0,
            "skills/plain.md",
            "---\nname: plain\ndescription: A plain skill with one file and no folder.\nwhen_to_use: Always.\n---\nBody.",
        );
        write(
            &dir.0,
            "jobs/job-search.md",
            "---\nname: job-search\ndescription: How to find fresh, realistic jobs fast\n---\nSearch.",
        );
        write(&dir.0, "secret.md", "top secret");
        let library = library(&dir.0);
        (dir, library)
    }

    mod tempdir {
        use std::path::PathBuf;

        pub struct Dir(pub PathBuf);

        impl Dir {
            pub fn new() -> Self {
                let path = std::env::temp_dir().join(format!(
                    "asterick-skills-{}-{:?}",
                    std::process::id(),
                    std::thread::current().id()
                ));
                let _ = std::fs::remove_dir_all(&path);
                std::fs::create_dir_all(&path).unwrap();
                Self(path)
            }
        }

        impl Drop for Dir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }

    #[test]
    fn scans_folders_and_flat_files_and_assigns_abilities() {
        let (_dir, library) = fixture();
        let all = library.visible(None);
        let names: Vec<_> = all.iter().map(|skill| skill.name.as_str()).collect();
        assert_eq!(names, ["plain", "job-search", "x-threads"]);
        let threads = all.iter().find(|s| s.name == "x-threads").unwrap();
        assert_eq!((threads.ability.as_str(), threads.version), ("x", 2));
        assert_eq!(threads.files, ["hooks.md"]);
        assert_eq!(library.visible(Some("x")).len(), 2);
        assert_eq!(library.visible(Some("jobs"))[0].name, "job-search");
    }

    #[test]
    fn reads_bodies_and_reference_files_with_a_header() {
        let (_dir, library) = fixture();
        assert_eq!(
            library.read("x-threads", None).unwrap(),
            "skill x-threads v2, 1 reference file: hooks.md\n1. Lead with the point."
        );
        assert_eq!(
            library.read("x-threads", Some("hooks.md")).unwrap(),
            "skill x-threads file hooks.md\nOpening lines."
        );
        assert_eq!(
            library.playbooks(&["plain", "missing"]),
            "\n\n## Playbook: plain\nBody."
        );
    }

    #[test]
    fn nothing_outside_the_roots_can_be_opened() {
        let (_dir, library) = fixture();
        for (name, file) in [
            ("../secret", None),
            ("..\\secret", None),
            ("x-threads", Some("../../secret.md")),
            ("x-threads", Some("..\\..\\secret")),
            ("plain", Some("SKILL.md")),
        ] {
            assert!(library.read(name, file).is_err(), "{name} {file:?}");
        }
    }

    #[test]
    fn the_index_is_capped_at_twelve_lines_with_a_tail() {
        let dir = tempdir::Dir::new();
        for number in 0..15 {
            write(
                &dir.0,
                &format!("skills/skill-{number:02}.md"),
                &format!(
                    "---\nname: skill-{number:02}\ndescription: Skill number {number} does one thing well.\nwhen_to_use: Test.\n---\nBody."
                ),
            );
        }
        let library = library(&dir.0);
        let index = library.index(None);
        assert_eq!(index.lines().count(), INDEX_LINES + 1);
        assert!(index.ends_with("and 4 more: read_skill(\"index\")"));
        assert_eq!(library.full_index(None).lines().count(), 15);
    }

    #[test]
    fn a_hand_edit_is_seen_on_refresh() {
        let (dir, library) = fixture();
        assert!(!library.refresh());
        write(
            &dir.0,
            "skills/plain.md",
            "---\nname: plain\ndescription: A plain skill, now with a changed description.\nwhen_to_use: Always.\n---\nBody.",
        );
        assert!(library.refresh());
        assert!(
            library
                .index(None)
                .contains("now with a changed description")
        );
    }

    #[test]
    fn long_bodies_warn_and_are_cut() {
        let dir = tempdir::Dir::new();
        write(
            &dir.0,
            "skills/long.md",
            &format!(
                "---\nname: long\ndescription: A skill with a body over the limit.\nwhen_to_use: Test.\n---\n{}",
                "x".repeat(7_000)
            ),
        );
        let library = library(&dir.0);
        assert_eq!(library.visible(None)[0].warnings.len(), 1);
        let body = library.read("long", None).unwrap();
        assert_eq!(body.lines().nth(1).unwrap().len(), BODY_LIMIT);
    }
}
