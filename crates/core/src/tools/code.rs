//! Read-only tools over a chat's working directory: `read_file`, `list_dir`, `glob` and `grep`.
//!
//! Every path goes through `canon` and then the gate, and the file read is the permitted path
//! itself. A read outside the working directory asks him first. A walk (`glob`, `grep`) checks
//! each file it finds without asking, so a protected file or a junction out of the folder it
//! walks is skipped, not read, and a walk never floods him with questions.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use grep::regex::RegexMatcherBuilder;
use grep::searcher::sinks::UTF8;
use grep::searcher::{BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolCtx, ToolError, ToolOutput};
use crate::chat::{Action, PathKey, Permit, Refused, canon, key_of};
use crate::model::ToolSpec;
use crate::store::StoreError;

/// What any one result may hand the model.
const MAX_CHARS: usize = 20_000;
const DEFAULT_LINES: usize = 400;
const MAX_LINES: usize = 2_000;
const MAX_LINE_CHARS: usize = 400;
/// A file larger than this is not read whole.
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 300;
const MAX_PATHS: usize = 200;
const MAX_MATCHES: usize = 200;
/// Files a walk looks at before it stops.
const MAX_WALK: usize = 20_000;

const NO_WORKDIR: &str =
    "no working directory is set for this chat; ask the user to pick one with the folder chip";

/// A failure the model reads as `error: <why>`.
fn refused(why: impl Into<String>) -> ToolError {
    ToolError::Store(StoreError::Invalid(why.into()))
}

/// The working directory as a key, and the folder itself.
fn root(ctx: &ToolCtx) -> Result<(PathBuf, PathKey), ToolError> {
    let dir = ctx.workdir.clone().ok_or_else(|| refused(NO_WORKDIR))?;
    let key = key_of(&dir).map_err(|error| refused(format!("the working directory: {error}")))?;
    Ok((dir, key))
}

/// What a refusal does to the turn: a rule is an error the model can work around; a no from
/// him counts toward the two that end the turn.
enum Settled {
    Allowed(Permit, PathKey),
    Denied(ToolOutput),
}

async fn settle(ctx: &ToolCtx, dir: &Path, given: &str) -> Result<Settled, ToolError> {
    let path = canon(dir, given).map_err(|error| refused(format!("{given}: {error}")))?;
    match ctx
        .gate
        .settle(ctx, Action::Read { path: path.clone() })
        .await
    {
        Ok(permit) => Ok(Settled::Allowed(permit, path)),
        Err(Refused::Rule(why)) => Err(refused(format!("{given}: {why}"))),
        Err(no) => Ok(Settled::Denied(ToolOutput {
            text: format!("error: {no}"),
            denied: true,
            ..ToolOutput::default()
        })),
    }
}

/// `key` relative to the working directory, with '/'; the whole key when it is outside.
fn relative(root: &PathKey, key: &PathKey) -> String {
    if key == root {
        return ".".to_owned();
    }
    key.as_str()
        .strip_prefix(root.as_str())
        .and_then(|rest| rest.strip_prefix('/'))
        .unwrap_or(key.as_str())
        .to_owned()
}

/// Cuts at a character boundary and says so.
fn capped(mut text: String, max: usize) -> String {
    if text.len() > max {
        let mut cut = max;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n[cut: the result reached its size cap; narrow the request]");
    }
    text
}

fn short_line(line: &str) -> String {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.chars().count() <= MAX_LINE_CHARS {
        return line.to_owned();
    }
    let mut out: String = line.chars().take(MAX_LINE_CHARS).collect();
    out.push_str(" [...]");
    out
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| refused(format!("the read stopped: {error}")))?
}

/// The files under `start` that `.gitignore` and the other ignore files keep, matching `glob`
/// when given, and only those the gate allows without asking. `within` is the permit `start`
/// was read under, when it was settled.
async fn walk(
    ctx: &ToolCtx,
    dir: &Path,
    start: &PathKey,
    glob: Option<&str>,
    within: Option<&Permit>,
) -> Result<(Vec<(PathKey, Permit)>, bool), ToolError> {
    let start_path = PathBuf::from(start.as_str());
    let pattern = glob.map(str::to_owned);
    let (found, full) = blocking(move || {
        let mut builder = WalkBuilder::new(&start_path);
        builder
            .hidden(false)
            .require_git(false)
            .git_global(false)
            .follow_links(false)
            .filter_entry(|entry| entry.file_name() != ".git");
        if let Some(pattern) = pattern {
            let mut over = OverrideBuilder::new(&start_path);
            over.add(&pattern)
                .map_err(|error| refused(format!("the glob {pattern:?}: {error}")))?;
            builder.overrides(
                over.build()
                    .map_err(|error| refused(format!("the glob {pattern:?}: {error}")))?,
            );
        }
        let mut found = Vec::new();
        let mut full = false;
        for entry in builder.build().flatten() {
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                continue;
            }
            if found.len() == MAX_WALK {
                full = true;
                break;
            }
            found.push(entry.into_path());
        }
        Ok((found, full))
    })
    .await?;
    let mut allowed = Vec::new();
    for path in found {
        let Some(text) = path.to_str() else { continue };
        let Ok(key) = canon(dir, text) else { continue };
        // Skipped silently: a protected file or a link out of the folder is not there for a walk.
        if let Some(permit) = ctx
            .gate
            .allows_quietly(ctx, Action::Read { path: key.clone() }, within)
            .await
        {
            allowed.push((key, permit));
        }
    }
    allowed.sort_by(|a, b| a.0.as_str().cmp(b.0.as_str()));
    Ok((allowed, full))
}

fn spec_object(properties: &Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": properties, "required": required })
}

/// Reads a text file in the working directory, with line numbers.
pub struct ReadFile;

#[derive(Deserialize)]
struct ReadArgs {
    path: String,
    /// The first line, counted from 1.
    offset: Option<usize>,
    limit: Option<usize>,
}

#[async_trait]
impl Tool for ReadFile {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "read_file",
            description: "Read a text file in the chat's working directory. Lines come numbered; \
                          use offset (first line, from 1) and limit for a long file. A file \
                          outside the working directory asks the user first.",
            parameters: spec_object(
                &json!({
                    "path": { "type": "string", "description": "Relative to the working directory, or absolute." },
                    "offset": { "type": "integer", "minimum": 1 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": MAX_LINES }
                }),
                &["path"],
            ),
        }
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: ReadArgs = serde_json::from_value(arguments)?;
        let (dir, root) = root(ctx)?;
        let (permit, path) = match settle(ctx, &dir, &args.path).await? {
            Settled::Allowed(permit, path) => (permit, path),
            Settled::Denied(output) => return Ok(output),
        };
        let shown = relative(&root, &path);
        let offset = args.offset.unwrap_or(1).max(1);
        let limit = args.limit.unwrap_or(DEFAULT_LINES).clamp(1, MAX_LINES);
        blocking(move || read_lines(&permit, &path, &shown, offset, limit)).await
    }
}

fn read_lines(
    permit: &Permit,
    path: &PathKey,
    shown: &str,
    offset: usize,
    limit: usize,
) -> Result<ToolOutput, ToolError> {
    if !permit.covers_read(path) {
        return Err(refused("that read was not allowed"));
    }
    let file = Path::new(path.as_str());
    let meta = std::fs::metadata(file).map_err(|error| refused(format!("{shown}: {error}")))?;
    if meta.is_dir() {
        return Err(refused(format!("{shown} is a folder; use list_dir")));
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(refused(format!(
            "{shown} is {} bytes, too large to read; use grep",
            meta.len()
        )));
    }
    let bytes = std::fs::read(file).map_err(|error| refused(format!("{shown}: {error}")))?;
    if bytes.iter().take(8_192).any(|byte| *byte == 0) {
        return Ok(format!("{shown} is a binary file of {} bytes", bytes.len()).into());
    }
    let text = String::from_utf8_lossy(&bytes);
    let total = text.lines().count();
    let mut out = String::new();
    for (index, line) in text.lines().enumerate().skip(offset - 1).take(limit) {
        writeln!(out, "{:>5}\t{}", index + 1, short_line(line)).ok();
    }
    let last = (offset - 1 + limit).min(total);
    let head = if total == 0 {
        format!("{shown}: empty file")
    } else if offset > total {
        format!("{shown}: {total} lines; offset {offset} is past the end")
    } else if offset == 1 && last == total {
        format!("{shown}: {total} lines")
    } else {
        format!("{shown}: lines {offset}-{last} of {total}")
    };
    Ok(capped(format!("{head}\n{out}"), MAX_CHARS).into())
}

/// Lists one folder of the working directory.
pub struct ListDir;

#[derive(Deserialize)]
struct ListArgs {
    #[serde(default)]
    path: Option<String>,
}

#[async_trait]
impl Tool for ListDir {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "list_dir",
            description: "List a folder in the chat's working directory: folders end in '/', \
                          files show their size.",
            parameters: spec_object(
                &json!({ "path": { "type": "string", "description": "Relative to the working directory; '.' for its top." } }),
                &[],
            ),
        }
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: ListArgs = serde_json::from_value(arguments)?;
        let (dir, root) = root(ctx)?;
        let given = args.path.unwrap_or_else(|| ".".to_owned());
        let (permit, path) = match settle(ctx, &dir, &given).await? {
            Settled::Allowed(permit, path) => (permit, path),
            Settled::Denied(output) => return Ok(output),
        };
        let shown = relative(&root, &path);
        blocking(move || {
            if !permit.covers_read(&path) {
                return Err(refused("that read was not allowed"));
            }
            let entries = std::fs::read_dir(path.as_str())
                .map_err(|error| refused(format!("{shown}: {error}")))?;
            let mut rows: Vec<(bool, String, u64)> = entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_str()?.to_owned();
                    let meta = entry.metadata().ok()?;
                    Some((!meta.is_dir(), name, meta.len()))
                })
                .filter(|(_, name, _)| name != ".git")
                .collect();
            rows.sort();
            let total = rows.len();
            let mut out = format!("{shown}: {total} entries\n");
            for (file, name, size) in rows.iter().take(MAX_ENTRIES) {
                if *file {
                    writeln!(out, "{name} ({size} bytes)").ok();
                } else {
                    writeln!(out, "{name}/").ok();
                }
            }
            if total > MAX_ENTRIES {
                writeln!(out, "[{} more not shown]", total - MAX_ENTRIES).ok();
            }
            Ok(capped(out, MAX_CHARS).into())
        })
        .await
    }
}

/// Finds files in the working directory by a glob pattern.
pub struct Glob;

#[derive(Deserialize)]
struct GlobArgs {
    pattern: String,
}

#[async_trait]
impl Tool for Glob {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "glob",
            description: "Find files in the chat's working directory by a glob such as \
                          '**/*.rs' or 'src/**/mod.rs'. Files the .gitignore skips are left out.",
            parameters: spec_object(&json!({ "pattern": { "type": "string" } }), &["pattern"]),
        }
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: GlobArgs = serde_json::from_value(arguments)?;
        let (dir, root) = root(ctx)?;
        let (files, full) = walk(ctx, &dir, &root, Some(&args.pattern), None).await?;
        if files.is_empty() {
            return Ok(format!("no file matches {}", args.pattern).into());
        }
        let mut out = format!("{} files match {}\n", files.len(), args.pattern);
        for (key, _) in files.iter().take(MAX_PATHS) {
            writeln!(out, "{}", relative(&root, key)).ok();
        }
        if files.len() > MAX_PATHS || full {
            writeln!(out, "[more not shown; narrow the pattern]").ok();
        }
        Ok(capped(out, MAX_CHARS).into())
    }
}

/// Searches file contents in the working directory with a regular expression.
pub struct Grep;

#[derive(Deserialize)]
struct GrepArgs {
    pattern: String,
    path: Option<String>,
    glob: Option<String>,
}

#[async_trait]
impl Tool for Grep {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "grep",
            description: "Search the files of the chat's working directory with a regular \
                          expression (case-insensitive when it has no capitals). Answers with \
                          path:line: text. Files the .gitignore skips are left out.",
            parameters: spec_object(
                &json!({
                    "pattern": { "type": "string" },
                    "path": { "type": "string", "description": "A folder or file to search in; the whole working directory by default." },
                    "glob": { "type": "string", "description": "Only files matching it, such as '*.rs'." }
                }),
                &["pattern"],
            ),
        }
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: GrepArgs = serde_json::from_value(arguments)?;
        let (dir, root) = root(ctx)?;
        let given = args.path.clone().unwrap_or_else(|| ".".to_owned());
        let (within, start) = match settle(ctx, &dir, &given).await? {
            Settled::Allowed(permit, path) => (permit, path),
            Settled::Denied(output) => return Ok(output),
        };
        let matcher = RegexMatcherBuilder::new()
            .case_smart(true)
            .build(&args.pattern)
            .map_err(|error| refused(format!("the pattern: {error}")))?;
        let (files, full) = walk(ctx, &dir, &start, args.glob.as_deref(), Some(&within)).await?;
        let pattern = args.pattern.clone();
        let root_key = root.clone();
        blocking(move || {
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(0))
                .line_number(true)
                .build();
            let mut out = String::new();
            let mut count = 0usize;
            let mut in_files = 0usize;
            for (key, permit) in &files {
                if count >= MAX_MATCHES || !permit.covers_read(key) {
                    continue;
                }
                let shown = relative(&root_key, key);
                let before = count;
                let _ = searcher.search_path(
                    &matcher,
                    Path::new(key.as_str()),
                    UTF8(|line, text| {
                        count += 1;
                        writeln!(out, "{shown}:{line}: {}", short_line(text.trim())).ok();
                        Ok(count < MAX_MATCHES)
                    }),
                );
                if count > before {
                    in_files += 1;
                }
            }
            if count == 0 {
                return Ok(format!("no match for {pattern}").into());
            }
            let mut head = format!("{count} matches in {in_files} files\n");
            if count >= MAX_MATCHES || full {
                head = format!("{count} matches (stopped at the cap; narrow the search)\n");
            }
            Ok(capped(head + &out, MAX_CHARS).into())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the temp folder.
    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asterick-code-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        dir
    }

    async fn run(tool: &dyn Tool, ctx: &ToolCtx, arguments: Value) -> Result<String, String> {
        tool.call_in(ctx, arguments)
            .await
            .map(|output| output.text)
            .map_err(|error| error.to_string())
    }

    #[tokio::test]
    async fn a_read_inside_the_workdir_needs_no_permission() {
        let dir = folder("inside");
        std::fs::write(dir.join("src/main.rs"), "fn main() {}\nfn cap() {}\n").unwrap();
        let (ctx, mut events) = ToolCtx::for_test(Some(dir.clone()));

        let text = run(&ReadFile, &ctx, json!({ "path": "src/main.rs" }))
            .await
            .unwrap();
        assert!(text.starts_with("src/main.rs: 2 lines"), "{text}");
        assert!(text.contains("    2\tfn cap() {}"), "{text}");
        let listed = run(&ListDir, &ctx, json!({ "path": "src" })).await.unwrap();
        assert!(listed.contains("main.rs ("), "{listed}");
        let found = run(&Glob, &ctx, json!({ "pattern": "**/*.rs" }))
            .await
            .unwrap();
        assert!(found.contains("src/main.rs"), "{found}");
        // Nothing was asked: no event went to him.
        assert!(events.try_recv().is_err());

        let (bare, _events) = ToolCtx::for_test(None);
        let error = run(&ReadFile, &bare, json!({ "path": "src/main.rs" }))
            .await
            .unwrap_err();
        assert!(error.contains("no working directory"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn dot_dot_and_a_junction_do_not_escape_the_workdir() {
        let outside = folder("outside");
        std::fs::write(outside.join("secret.txt"), "the outside words").unwrap();
        let dir = folder("escape");
        std::fs::write(dir.join(".env"), "KEY=the env words").unwrap();
        let (ctx, _events) = ToolCtx::for_test(Some(dir.clone()));
        let back = format!(
            "../{}/secret.txt",
            outside.file_name().unwrap().to_str().unwrap()
        );
        for path in [
            back.as_str(),
            ".env",
            outside.join("secret.txt").to_str().unwrap(),
        ] {
            let error = run(&ReadFile, &ctx, json!({ "path": path }))
                .await
                .unwrap_err();
            assert!(
                error.contains(crate::chat::gate::NOT_YET),
                "{path}: {error}"
            );
        }

        #[cfg(windows)]
        {
            let link = dir.join("src").join("out");
            let made = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(&outside)
                .output()
                .unwrap();
            assert!(made.status.success(), "{made:?}");
            let error = run(&ReadFile, &ctx, json!({ "path": "src/out/secret.txt" }))
                .await
                .unwrap_err();
            assert!(error.contains(crate::chat::gate::NOT_YET), "{error}");
            let matches = run(&Grep, &ctx, json!({ "pattern": "words" }))
                .await
                .unwrap();
            assert_eq!(matches, "no match for words");
            let _ = std::fs::remove_dir(&link);
        }
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[tokio::test]
    async fn grep_skips_ignored_files() {
        let dir = folder("grep");
        std::fs::write(dir.join(".gitignore"), "build/\n").unwrap();
        std::fs::create_dir_all(dir.join("build")).unwrap();
        std::fs::write(dir.join("build/out.rs"), "const REPLY_CAP: u32 = 1;\n").unwrap();
        std::fs::write(
            dir.join("src/lib.rs"),
            "// top\nconst REPLY_CAP: u32 = 5;\n",
        )
        .unwrap();
        let (ctx, _events) = ToolCtx::for_test(Some(dir.clone()));

        let text = run(&Grep, &ctx, json!({ "pattern": "reply_cap" }))
            .await
            .unwrap();
        assert!(text.starts_with("1 matches in 1 files"), "{text}");
        assert!(
            text.contains("src/lib.rs:2: const REPLY_CAP: u32 = 5;"),
            "{text}"
        );
        assert!(!text.contains("build"), "{text}");
        let typed = run(&Grep, &ctx, json!({ "pattern": "REPLY", "glob": "*.md" }))
            .await
            .unwrap();
        assert_eq!(typed, "no match for REPLY");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
