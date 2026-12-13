//! `edit_file` and `write_file`: a change is shown to him as a diff, and the file is written
//! only after he says yes, through `fs::write` and the permit he gave.

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};
use similar::{ChangeTag, TextDiff};

use super::fs::{self, UndoRecord};
use super::{Effect, Tool, ToolCtx, ToolError, ToolOutput};
use crate::chat::{Action, PathKey, Refused, canon, key_of};
use crate::model::ToolSpec;
use crate::store::StoreError;

/// A file larger than this is not edited.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// He must be able to read what he approves.
const MAX_DIFF_BYTES: usize = 200 * 1024;

const NO_WORKDIR: &str =
    "no working directory is set for this chat; ask the user to pick one with the folder chip";

fn refused(why: impl Into<String>) -> ToolError {
    ToolError::Store(StoreError::Invalid(why.into()))
}

/// The edit worked out in memory, before anything touches the disk.
struct Change {
    key: PathKey,
    /// The path as the model wrote it, joined to the working directory.
    real: PathBuf,
    shown: String,
    given: String,
    before: Option<Vec<u8>>,
    after: Vec<u8>,
    diff: String,
    added: usize,
    removed: usize,
}

fn located(ctx: &ToolCtx, given: &str) -> Result<(PathBuf, PathKey, PathBuf, String), ToolError> {
    let dir = ctx.workdir.clone().ok_or_else(|| refused(NO_WORKDIR))?;
    let root = key_of(&dir).map_err(|error| refused(format!("the working directory: {error}")))?;
    let key = canon(&dir, given).map_err(|error| refused(format!("{given}: {error}")))?;
    let real = if Path::new(given).is_absolute() {
        PathBuf::from(given)
    } else {
        dir.join(given)
    };
    let shown = key
        .as_str()
        .strip_prefix(root.as_str())
        .and_then(|rest| rest.strip_prefix('/'))
        .map_or_else(|| key.to_string(), str::to_owned);
    Ok((dir, key, real, shown))
}

/// The file's bytes and text, or `None` when there is no file yet.
fn read_text(real: &Path, shown: &str) -> Result<Option<(Vec<u8>, String)>, ToolError> {
    let meta = match std::fs::metadata(real) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(refused(format!("{shown}: {error}"))),
    };
    if meta.is_dir() {
        return Err(refused(format!("{shown} is a folder")));
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(refused(format!(
            "{shown} is {} bytes, too large to edit here",
            meta.len()
        )));
    }
    let bytes = std::fs::read(real).map_err(|error| refused(format!("{shown}: {error}")))?;
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| refused(format!("{shown} is not UTF-8 text")))?;
    Ok(Some((bytes, text)))
}

/// The unified diff of two texts with `\n` line ends, and its added and removed line counts.
fn diff_of(before: &str, after: &str, shown: &str) -> (String, usize, usize) {
    let diff = TextDiff::from_lines(before, after);
    let (mut added, mut removed) = (0, 0);
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    let text = diff
        .unified_diff()
        .context_radius(3)
        .header(shown, shown)
        .to_string();
    (text, added, removed)
}

fn lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

/// Replaces `old` with `new` in `text`, matching across CRLF files with `\n` on both sides and
/// putting CRLF back.
fn replaced(
    text: &str,
    old: &str,
    new: &str,
    all: bool,
    shown: &str,
) -> Result<(String, String, String), ToolError> {
    let crlf = text.contains("\r\n");
    let (plain, old, new) = (lf(text), lf(old), lf(new));
    if old.is_empty() {
        return Err(refused("old is empty; to make a new file use write_file"));
    }
    let found = plain.matches(old.as_str()).count();
    if found == 0 {
        return Err(refused(format!(
            "the old text was not found in {shown}; read the file again and copy it exactly"
        )));
    }
    if found > 1 && !all {
        return Err(refused(format!(
            "the old text was found {found} times in {shown}; give more of the lines around it, \
             or set replace_all"
        )));
    }
    let after = if all {
        plain.replace(old.as_str(), &new)
    } else {
        plain.replacen(old.as_str(), &new, 1)
    };
    if after == plain {
        return Err(refused("the edit changes nothing"));
    }
    let written = if crlf {
        after.replace('\n', "\r\n")
    } else {
        after.clone()
    };
    Ok((plain, after, written))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| refused(format!("the edit stopped: {error}")))?
}

/// Asks the gate with the diff, then writes, after checking nothing moved while he decided.
async fn apply(ctx: &ToolCtx, undo: &Path, change: Change) -> Result<ToolOutput, ToolError> {
    if change.diff.len() > MAX_DIFF_BYTES {
        return Err(refused(
            "the diff is over 200 KB, too long to read before approving; make smaller edits",
        ));
    }
    let action = Action::Write {
        path: change.key.clone(),
        diff: change.diff.clone(),
        before: change.before.as_deref().map(fs::hash),
    };
    let permit = match ctx.gate.settle(ctx, action).await {
        Ok(permit) => permit,
        Err(Refused::Rule(why)) => return Err(refused(format!("{}: {why}", change.shown))),
        Err(no) => {
            return Ok(ToolOutput {
                text: format!("error: {no}"),
                denied: true,
                ..ToolOutput::default()
            });
        }
    };
    let dir = ctx.workdir.clone().ok_or_else(|| refused(NO_WORKDIR))?;
    let undo = undo.to_path_buf();
    let (session, call) = (ctx.session, ctx.call_id.clone());
    blocking(move || {
        let now = read_text(&change.real, &change.shown)?.map(|(bytes, _)| bytes);
        if now.as_deref().map(fs::hash) != change.before.as_deref().map(fs::hash) {
            return Err(refused(
                "the file changed while you were deciding; read it again",
            ));
        }
        if canon(&dir, &change.given).ok().as_ref() != Some(&change.key) {
            return Err(refused("the path now leads somewhere else; read it again"));
        }
        let record = UndoRecord {
            path: change.real.clone(),
            before: change
                .before
                .as_ref()
                .map(|bytes| String::from_utf8_lossy(bytes).into_owned()),
            after_hash: fs::hex(&fs::hash(&change.after)),
        };
        fs::save_undo(&undo, session, &call, &record)
            .map_err(|error| refused(format!("the undo copy could not be kept: {error}")))?;
        fs::write(&permit, &change.key, &change.real, &change.after)
            .map_err(|error| refused(format!("{}: {error}", change.shown)))?;
        let verb = if change.before.is_some() {
            "edited"
        } else {
            "created"
        };
        Ok(format!(
            "{verb} {}: +{} -{}",
            change.shown, change.added, change.removed
        )
        .into())
    })
    .await
}

fn spec_object(properties: &Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": properties, "required": required })
}

/// Replaces exact text in a file.
pub struct EditFile {
    undo: PathBuf,
}

impl EditFile {
    /// `undo` is where the content before each edit is kept for his Undo button.
    #[must_use]
    pub fn new(undo: PathBuf) -> Self {
        Self { undo }
    }
}

#[derive(Deserialize)]
struct EditArgs {
    path: String,
    old: String,
    new: String,
    #[serde(default)]
    replace_all: bool,
}

#[async_trait]
impl Tool for EditFile {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "edit_file",
            description: "Change a file by replacing exact text. old must match the file exactly \
                          (copy it from read_file without the line numbers) and occur once, \
                          unless replace_all is true. The user sees the diff and approves it \
                          before the file is written.",
            parameters: spec_object(
                &json!({
                    "path": { "type": "string", "description": "Relative to the working directory." },
                    "old": { "type": "string" },
                    "new": { "type": "string" },
                    "replace_all": { "type": "boolean" }
                }),
                &["path", "old", "new"],
            ),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Edit
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: EditArgs = serde_json::from_value(arguments)?;
        let (_, key, real, shown) = located(ctx, &args.path)?;
        let change = blocking(move || {
            let (bytes, text) = read_text(&real, &shown)?.ok_or_else(|| {
                refused(format!("{shown} does not exist; to make it use write_file"))
            })?;
            let (plain, after, written) =
                replaced(&text, &args.old, &args.new, args.replace_all, &shown)?;
            let (diff, added, removed) = diff_of(&plain, &after, &shown);
            Ok(Change {
                key,
                real,
                shown,
                given: args.path,
                before: Some(bytes),
                after: written.into_bytes(),
                diff,
                added,
                removed,
            })
        })
        .await?;
        apply(ctx, &self.undo, change).await
    }
}

/// Writes a whole file, new or replaced.
pub struct WriteFile {
    undo: PathBuf,
}

impl WriteFile {
    #[must_use]
    pub fn new(undo: PathBuf) -> Self {
        Self { undo }
    }
}

#[derive(Deserialize)]
struct WriteArgs {
    path: String,
    content: String,
}

#[async_trait]
impl Tool for WriteFile {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "write_file",
            description: "Write a whole file: a new one, or replace one completely. Prefer \
                          edit_file for a change to an existing file. The user sees the diff and \
                          approves it before the file is written.",
            parameters: spec_object(
                &json!({
                    "path": { "type": "string", "description": "Relative to the working directory." },
                    "content": { "type": "string" }
                }),
                &["path", "content"],
            ),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Edit
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: WriteArgs = serde_json::from_value(arguments)?;
        let (_, key, real, shown) = located(ctx, &args.path)?;
        let change = blocking(move || {
            let before = read_text(&real, &shown)?;
            if before
                .as_ref()
                .is_some_and(|(_, text)| *text == args.content)
            {
                return Err(refused(format!("{shown} already has that content")));
            }
            let old = before
                .as_ref()
                .map(|(_, text)| lf(text))
                .unwrap_or_default();
            let (diff, added, removed) = diff_of(&old, &lf(&args.content), &shown);
            Ok(Change {
                key,
                real,
                shown,
                given: args.path,
                before: before.map(|(bytes, _)| bytes),
                after: args.content.into_bytes(),
                diff,
                added,
                removed,
            })
        })
        .await?;
        apply(ctx, &self.undo, change).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crlf_file_matches_with_plain_newlines_and_keeps_crlf() {
        let text = "fn a() {\r\n    1\r\n}\r\n";
        let (plain, after, written) = replaced(text, "    1\n", "    2\n", false, "x.rs").unwrap();
        assert_eq!(plain, "fn a() {\n    1\n}\n");
        assert_eq!(after, "fn a() {\n    2\n}\n");
        assert_eq!(written, "fn a() {\r\n    2\r\n}\r\n");
        let (diff, added, removed) = diff_of(&plain, &after, "x.rs");
        assert_eq!((added, removed), (1, 1));
        assert!(diff.contains("-    1\n+    2\n"), "{diff}");
    }

    #[test]
    fn old_text_must_occur_once_unless_replace_all() {
        let text = "a\nb\na\n";
        let twice = replaced(text, "a", "c", false, "x")
            .err()
            .unwrap()
            .to_string();
        assert!(twice.contains("found 2 times"), "{twice}");
        let none = replaced(text, "z", "c", false, "x")
            .err()
            .unwrap()
            .to_string();
        assert!(none.contains("not found"), "{none}");
        assert_eq!(replaced(text, "a", "c", true, "x").unwrap().2, "c\nb\nc\n");
    }
}
