//! The permission engine: what a chat may do without asking, the question to him when it may
//! not, and the grants his answers leave.
//!
//! `decide` is pure: no clock, no database, no I/O. `Permissions` is the gate around it. The
//! model can never approve its own permission: a question is answered only by [`Permissions::answer`],
//! which only the HTTP route calls, with an id the model never sees.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, TimeDelta, Utc};
use serde::Deserialize;
use tokio::sync::oneshot;

use super::Mode;
use super::commands::{self, Split};
use super::gate::{Action, BatchFile, Choice, Gate, Permit, Refused, Scope};
use super::paths::{PathKey, key_of};
use super::protected::{is_own, path_reason, write_reason};
use crate::agent::{AgentEvent, AskedFile};
use crate::store::{Grant, GrantKind, NewGrant, SessionId, Store, StoreError};
use crate::tools::{ToolCtx, fs};

/// The time, so the tests can move it.
pub trait Clock: Send + Sync {
    fn now(&self) -> DateTime<Utc>;
}

#[derive(Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> DateTime<Utc> {
        Utc::now()
    }
}

/// What `decide` knows about the chat and the machine.
pub struct Facts<'a> {
    pub workdir: Option<&'a PathKey>,
    /// `[projects] clone_root`: C:\coding. Without one, every path counts as outside it.
    pub clone_root: Option<&'a PathKey>,
    /// Asterick's own data and config.
    pub asterick: &'a [PathKey],
    /// His home folder: a folder grant is never this wide.
    pub home: Option<&'a PathKey>,
    pub mode: Mode,
    pub now: DateTime<Utc>,
    /// What the command denylist needs besides the line; an empty one when `None`.
    pub commands: Option<&'a commands::Facts>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    Ask {
        choices: &'static [Choice],
        warning: Option<&'static str>,
    },
    Refuse(&'static str),
}

pub const ALL: &[Choice] = &[
    Choice::Once,
    Choice::Hour,
    Choice::TwoHours,
    Choice::Always,
    Choice::Deny,
];
pub const TIMED: &[Choice] = &[Choice::Once, Choice::Hour, Choice::TwoHours, Choice::Deny];
pub const ONCE: &[Choice] = &[Choice::Once, Choice::Deny];

const PLAN_MODE: &str =
    "this chat is in Plan mode: it can read and propose a plan, not change files or run commands";
const OWN: &str = "this is Asterick's own data; a chat never reads or changes it";
const FAR: &str = "this is outside C:\\coding";
const NO_WORKDIR: &str = "no working directory is set for this chat";

/// `path` is `root` or inside it, on whole parts.
fn under(path: &str, root: &str) -> bool {
    path == root
        || (path.len() > root.len()
            && path.starts_with(root)
            && path.as_bytes()[root.len()] == b'/')
}

#[must_use]
pub fn decide(facts: &Facts<'_>, grants: &[Grant], action: &Action) -> Verdict {
    if let Action::WriteBatch { files } = action {
        return batch_verdict(facts, grants, files);
    }
    decide_one(facts, grants, action)
}

/// A batch as each of its files would be decided alone, taken together: refused when any one is,
/// allowed when every one is, and otherwise one question offering only what every file offers.
fn batch_verdict(facts: &Facts<'_>, grants: &[Grant], files: &[BatchFile]) -> Verdict {
    if files.is_empty() {
        return Verdict::Refuse("there are no files to write");
    }
    let mut choices = ALL;
    let mut warning = None;
    let mut asks = false;
    for file in files {
        match decide_one(facts, grants, &file.as_write()) {
            Verdict::Refuse(why) => return Verdict::Refuse(why),
            Verdict::Allow => {}
            Verdict::Ask {
                choices: offered,
                warning: why,
            } => {
                asks = true;
                if offered.len() < choices.len() {
                    choices = offered;
                }
                warning = warning.or(why);
            }
        }
    }
    if asks {
        Verdict::Ask { choices, warning }
    } else {
        Verdict::Allow
    }
}

fn decide_one(facts: &Facts<'_>, grants: &[Grant], action: &Action) -> Verdict {
    // 1. Plan mode has no hands. First, so nothing below can let a change through.
    if facts.mode == Mode::Plan && !matches!(action, Action::Read { .. }) {
        return Verdict::Refuse(PLAN_MODE);
    }
    // 2. Asterick's own data (its database, the grants in it, the undo copies) is never read or
    //    changed: a chat that could write it would be approving itself.
    if let Action::Read { path } | Action::Write { path, .. } = action
        && is_own(path, facts.asterick)
    {
        return Verdict::Refuse(OWN);
    }
    // 3. Commands always ask, in every mode, and offer only Allow once and Deny: no grant is
    //    looked at and none is ever stored. A protected command is refused outright.
    if let Action::Command { line } = action {
        return command_verdict(facts, line);
    }
    // 4. Protected paths ask every time. No grant and no mode is looked at.
    if let Some(why) = protected(facts, action) {
        return Verdict::Ask {
            choices: ONCE,
            warning: Some(why),
        };
    }
    let inside = |path: &PathKey| {
        facts
            .workdir
            .is_some_and(|root| path.is_under(root.as_str()))
    };
    let near = |path: &PathKey| {
        facts
            .clone_root
            .is_some_and(|root| path.is_under(root.as_str()))
    };
    match action {
        Action::Read { path } if inside(path) => return Verdict::Allow,
        // Auto-accept edits: an edit inside the working directory, and inside C:\coding.
        Action::Write { path, .. }
            if facts.mode == Mode::AutoEdits && inside(path) && near(path) =>
        {
            return Verdict::Allow;
        }
        _ => {}
    }
    // 5. A live grant of this chat.
    if covered(grants, facts.now, action) {
        return Verdict::Allow;
    }
    // 6. Ask. How long he may say yes for depends on where it is.
    let far = |path: &PathKey| !near(path);
    match action {
        Action::Write { path, .. } if far(path) => Verdict::Ask {
            choices: TIMED,
            warning: Some(FAR),
        },
        Action::Read { path } if far(path) => Verdict::Ask {
            choices: ALL,
            warning: Some(FAR),
        },
        _ => Verdict::Ask {
            choices: ALL,
            warning: None,
        },
    }
}

/// A command: refused when protected, otherwise a question with only Allow once and Deny. A
/// line that cannot be read, or writes to a file with `>`, says why on the card.
fn command_verdict(facts: &Facts<'_>, line: &str) -> Verdict {
    if facts.workdir.is_none() {
        return Verdict::Refuse(NO_WORKDIR);
    }
    let fallback = commands::Facts::default();
    let known = facts.commands.unwrap_or(&fallback);
    let split = commands::split(line);
    if let Some(why) = commands::protected_reason(line, &split, known) {
        return Verdict::Refuse(why);
    }
    let warning = match split {
        Split::Opaque(why) => Some(why),
        Split::Parts(_) => None,
    };
    Verdict::Ask {
        choices: ONCE,
        warning,
    }
}

fn protected(facts: &Facts<'_>, action: &Action) -> Option<&'static str> {
    match action {
        Action::Read { path } => path_reason(path, facts.asterick),
        Action::Write { path, .. } => write_reason(path, facts.asterick),
        // A batch is decided file by file, before this is reached.
        Action::Command { .. } | Action::WriteBatch { .. } => None,
    }
}

fn live(grant: &Grant, now: DateTime<Utc>) -> bool {
    grant.revoked_at.is_none() && grant.expires_at.is_none_or(|end| now < end)
}

fn covered(grants: &[Grant], now: DateTime<Utc>, action: &Action) -> bool {
    let mut live = grants.iter().filter(|grant| live(grant, now));
    match action {
        // A write grant also lets it read there.
        Action::Read { path } => {
            live.any(|g| g.kind != GrantKind::Command && under(path.as_str(), &g.prefix))
        }
        Action::Write { path, .. } => {
            live.any(|g| g.kind == GrantKind::Write && under(path.as_str(), &g.prefix))
        }
        // Commands always ask: a command grant, live or not, covers nothing.
        Action::Command { .. } => false,
        Action::WriteBatch { files } => files
            .iter()
            .all(|file| covered(grants, now, &file.as_write())),
    }
}

/// A folder this wide is never granted: a drive root, or his home folder or above it, outside
/// C:\coding.
fn too_wide(folder: &str, facts: &Facts<'_>) -> bool {
    let near = facts
        .clone_root
        .is_some_and(|root| under(folder, root.as_str()));
    (folder.split('/').count() < 3 && !near)
        || facts.home.is_some_and(|home| under(home.as_str(), folder))
}

/// The prefix a path grant covers. The server works it out from the action and the scope he
/// picked; the request carries no path, so nothing on the client can widen it.
fn prefix_for(path: &PathKey, is_folder: bool, scope: Scope, facts: &Facts<'_>) -> String {
    let file = path.as_str();
    if scope == Scope::Workdir
        && let Some(root) = facts.workdir.filter(|root| path.is_under(root.as_str()))
    {
        return root.to_string();
    }
    if scope == Scope::File {
        return file.to_owned();
    }
    let folder = if is_folder {
        file
    } else {
        file.rsplit_once('/').map_or(file, |(folder, _)| folder)
    };
    if too_wide(folder, facts) {
        file.to_owned()
    } else {
        folder.to_owned()
    }
}

/// The rows his answer leaves. `is_folder`: the path is a folder (a `list_dir`), whose folder
/// grant is itself.
#[must_use]
pub fn grant_for(
    action: &Action,
    answer: Answer,
    is_folder: bool,
    facts: &Facts<'_>,
) -> Vec<NewGrant> {
    let expires_at = match answer.choice {
        Choice::Once | Choice::Deny => return Vec::new(),
        Choice::Hour => Some(facts.now + TimeDelta::hours(1)),
        Choice::TwoHours => Some(facts.now + TimeDelta::hours(2)),
        Choice::Always => None,
    };
    let (kind, path) = match action {
        Action::Read { path } => (GrantKind::Read, path),
        Action::Write { path, .. } => (GrantKind::Write, path),
        // Commands always ask: no answer leaves a command grant.
        Action::Command { .. } => return Vec::new(),
        // One grant per folder the batch wrote in, each as wide as a single write's would be.
        Action::WriteBatch { files } => {
            let mut rows: Vec<NewGrant> = Vec::new();
            for file in files {
                let prefix = prefix_for(&file.path, false, answer.scope, facts);
                if !rows.iter().any(|row| row.prefix == prefix) {
                    rows.push(NewGrant {
                        kind: GrantKind::Write,
                        prefix,
                        expires_at,
                    });
                }
            }
            return rows;
        }
    };
    vec![NewGrant {
        kind,
        prefix: prefix_for(path, is_folder, answer.scope, facts),
        expires_at,
    }]
}

/// A path as he reads it: relative to the working directory inside it, whole outside it.
fn shown(path: &str, facts: &Facts<'_>) -> String {
    facts
        .workdir
        .and_then(|root| {
            if path == root.as_str() {
                return Some(".".to_owned());
            }
            path.strip_prefix(root.as_str())
                .and_then(|rest| rest.strip_prefix('/'))
                .map(str::to_owned)
        })
        .unwrap_or_else(|| path.to_owned())
}

/// Lines added and removed in a unified diff.
fn counts(diff: &str) -> (usize, usize) {
    diff.lines().fold((0, 0), |(added, removed), line| {
        if line.starts_with("+++") || line.starts_with("---") {
            (added, removed)
        } else if line.starts_with('+') {
            (added + 1, removed)
        } else if line.starts_with('-') {
            (added, removed + 1)
        } else {
            (added, removed)
        }
    })
}

/// The card's head line, written by the server from the action, never by the model.
fn summary(action: &Action, facts: &Facts<'_>) -> String {
    match action {
        Action::Read { path } => format!("Read {}", shown(path.as_str(), facts)),
        Action::Write { path, before, .. } => {
            let verb = if before.is_some() { "Edit" } else { "Create" };
            format!("{verb} {}", shown(path.as_str(), facts))
        }
        Action::Command { line } => format!("Run {line}"),
        Action::WriteBatch { files } => {
            let replaced = files.iter().filter(|file| file.before.is_some()).count();
            let count = files.len();
            let noun = if count == 1 { "file" } else { "files" };
            match replaced {
                0 => format!("Save {count} new {noun}"),
                n if n == count => format!("Save {count} {noun}, replacing what is there"),
                n => format!("Save {count} {noun} ({n} replace existing ones)"),
            }
        }
    }
}

/// The diff, the full path, or the command.
fn detail(action: &Action) -> String {
    match action {
        Action::Read { path } => path.to_string(),
        Action::Write { diff, .. } => diff.clone(),
        Action::Command { line } => line.clone(),
        Action::WriteBatch { files } => files
            .iter()
            .map(|file| file.diff.as_str())
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

/// Each file of a batch as the card lists it; empty for any other action.
fn asked_files(action: &Action, facts: &Facts<'_>) -> Vec<AskedFile> {
    let Action::WriteBatch { files } = action else {
        return Vec::new();
    };
    files
        .iter()
        .map(|file| {
            let (added, removed) = if file.binary { (0, 0) } else { counts(&file.diff) };
            AskedFile {
                path: shown(file.path.as_str(), facts),
                exists: file.before.is_some(),
                added,
                removed,
                diff: if file.binary { String::new() } else { file.diff.clone() },
                binary: file.binary,
                bytes: file.bytes,
            }
        })
        .collect()
}

/// The line the card folds to.
fn label(
    action: &Action,
    answer: Answer,
    rows: &[NewGrant],
    timed_out: bool,
    facts: &Facts<'_>,
) -> String {
    let span = match answer.choice {
        Choice::Hour => "for 1 hour",
        Choice::TwoHours => "for 2 hours",
        _ => "always",
    };
    let wide = rows.first().map(|row| shown(&row.prefix, facts));
    match action {
        Action::Write { path, diff, .. } => {
            let file = shown(path.as_str(), facts);
            let (added, removed) = counts(diff);
            match (answer.choice, wide) {
                (Choice::Deny, _) if timed_out => {
                    format!("Not answered in time: {file} was not changed")
                }
                (Choice::Deny, _) => format!("Rejected: {file}"),
                (_, Some(wide)) => {
                    format!("Applied: {file} +{added} -{removed}. Edits in {wide} allowed {span}")
                }
                _ => format!("Applied: {file} +{added} -{removed}"),
            }
        }
        Action::Read { path } => {
            let file = shown(path.as_str(), facts);
            match (answer.choice, wide) {
                (Choice::Deny, _) if timed_out => {
                    format!("Not answered in time: {file} was not read")
                }
                (Choice::Deny, _) => format!("Denied: read {file}"),
                (_, Some(wide)) => format!("Allowed {span}: read in {wide}"),
                _ => format!("Allowed once: read {file}"),
            }
        }
        Action::Command { line } => match answer.choice {
            Choice::Deny if timed_out => format!("Not answered in time: {line} was not run"),
            Choice::Deny => format!("Denied: {line}"),
            _ => format!("Allowed once: {line}"),
        },
        Action::WriteBatch { files } => {
            let what = batch_words(files, facts);
            match (answer.choice, wide) {
                (Choice::Deny, _) if timed_out => {
                    format!("Not answered in time: nothing was saved ({what})")
                }
                (Choice::Deny, _) => format!("Rejected: nothing was saved ({what})"),
                (_, Some(wide)) => format!("Saved {what}. Edits in {wide} allowed {span}"),
                _ => format!("Saved {what}"),
            }
        }
    }
}

/// "3 files: index.html, app.js, style.css" (at most four names).
fn batch_words(files: &[BatchFile], facts: &Facts<'_>) -> String {
    let names: Vec<String> = files
        .iter()
        .take(4)
        .map(|file| shown(file.path.as_str(), facts))
        .collect();
    let more = files.len().saturating_sub(4);
    let list = if more > 0 {
        format!("{} and {more} more", names.join(", "))
    } else {
        names.join(", ")
    };
    match files.len() {
        1 => list,
        count => format!("{count} files: {list}"),
    }
}

/// His answer, as the HTTP route receives it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Answer {
    pub choice: Choice,
    #[serde(default)]
    pub scope: Scope,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum AnswerError {
    #[error("no question with that id is waiting in this chat")]
    NotWaiting,
    #[error("that answer was not offered for this question")]
    NotOffered,
}

#[derive(Debug, thiserror::Error)]
pub enum UndoError {
    #[error("there is nothing to undo for that call")]
    Missing,
    #[error("the file changed after the edit, so it was not put back")]
    Changed,
    #[error("{0}")]
    Failed(String),
}

struct Waiting {
    session: SessionId,
    choices: &'static [Choice],
    answer: oneshot::Sender<Answer>,
}

type Questions = Mutex<HashMap<String, Waiting>>;

/// Whatever happens to the asking call, its question stops being answerable.
struct Tidy<'a> {
    waiting: &'a Questions,
    id: String,
}

impl Drop for Tidy<'_> {
    fn drop(&mut self) {
        self.waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.id);
    }
}

/// The gate of every chat: decides, asks him, and keeps his grants.
pub struct Permissions {
    store: Store,
    clock: Arc<dyn Clock>,
    /// How long a question waits: 10 minutes.
    patience: Duration,
    asterick: Vec<PathKey>,
    clone_root: Option<PathKey>,
    home: Option<PathKey>,
    /// Where the content before each edit is kept for his Undo button.
    undo: PathBuf,
    waiting: Questions,
    /// The port Asterick listens on, and its data folder's name: a command naming either is
    /// protected.
    port: Option<u16>,
    data_dir_name: Option<String>,
}

impl Permissions {
    #[must_use]
    pub fn new(
        store: Store,
        clock: Arc<dyn Clock>,
        asterick: Vec<PathKey>,
        clone_root: Option<PathKey>,
        undo: PathBuf,
    ) -> Self {
        let home = std::env::var_os("USERPROFILE").and_then(|home| key_of(Path::new(&home)).ok());
        Self {
            store,
            clock,
            patience: Duration::from_secs(600),
            asterick,
            clone_root,
            home,
            undo,
            waiting: Mutex::new(HashMap::new()),
            port: None,
            data_dir_name: None,
        }
    }

    /// Where Asterick itself is reached and kept, for the command denylist.
    #[must_use]
    pub fn with_server(mut self, port: u16, data_dir_name: Option<String>) -> Self {
        self.port = Some(port);
        self.data_dir_name = data_dir_name.map(|name| name.to_lowercase());
        self
    }

    #[must_use]
    pub fn with_patience(mut self, patience: Duration) -> Self {
        self.patience = patience;
        self
    }

    /// Asterick's own data and config, which no chat may work in.
    #[must_use]
    pub fn own_data(&self) -> &[PathKey] {
        &self.asterick
    }

    #[must_use]
    pub fn undo_dir(&self) -> &Path {
        &self.undo
    }

    #[must_use]
    pub fn now(&self) -> DateTime<Utc> {
        self.clock.now()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Waiting>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn facts<'a>(
        &'a self,
        workdir: Option<&'a PathKey>,
        mode: Mode,
        now: DateTime<Utc>,
    ) -> Facts<'a> {
        Facts {
            workdir,
            clone_root: self.clone_root.as_ref(),
            asterick: &self.asterick,
            home: self.home.as_ref(),
            mode,
            now,
            commands: None,
        }
    }

    /// What the denylist needs for a command run in `workdir`: his git aliases are read there.
    async fn command_facts(&self, workdir: Option<&Path>) -> commands::Facts {
        let git_aliases = match workdir {
            Some(dir) => commands::parse_aliases(&crate::tools::git_aliases(dir).await),
            None => std::collections::HashSet::new(),
        };
        commands::Facts {
            workdir: workdir.and_then(commands::workdir_key),
            port: self.port,
            data_dir_name: self.data_dir_name.clone(),
            asterick: self.asterick.clone(),
            git_aliases,
            venv: std::env::var_os("VIRTUAL_ENV").is_some(),
        }
    }

    /// The chat's live grants, for the Permissions list.
    pub async fn grants(&self, session: SessionId) -> Result<Vec<Grant>, StoreError> {
        self.store.live_grants(session, self.clock.now()).await
    }

    pub async fn revoke(&self, session: SessionId, grant: i64) -> Result<(), StoreError> {
        self.store
            .revoke_grant(session, grant, self.clock.now())
            .await
    }

    /// Called by the HTTP route and by nothing else.
    pub fn answer(&self, session: SessionId, id: &str, answer: Answer) -> Result<(), AnswerError> {
        let mut waiting = self.lock();
        let entry = waiting
            .get(id)
            .filter(|entry| entry.session == session)
            .ok_or(AnswerError::NotWaiting)?;
        if !entry.choices.contains(&answer.choice) {
            // "Always" for a protected action: the question stays open.
            return Err(AnswerError::NotOffered);
        }
        let entry = waiting.remove(id).ok_or(AnswerError::NotWaiting)?;
        entry
            .answer
            .send(answer)
            .map_err(|_| AnswerError::NotWaiting)
    }

    /// Puts back what an edit replaced, while the file still holds what the edit wrote. His
    /// button, not a tool.
    pub async fn undo(&self, session: SessionId, call: &str) -> Result<String, UndoError> {
        let undo = self.undo.clone();
        let call = call.to_owned();
        tokio::task::spawn_blocking(move || {
            let record = fs::load_undo(&undo, session, &call).map_err(|_| UndoError::Missing)?;
            let key = key_of(&record.path).map_err(|error| UndoError::Failed(error.to_string()))?;
            let now = match std::fs::read(&record.path) {
                Ok(bytes) => Some(bytes),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(error) => return Err(UndoError::Failed(error.to_string())),
            };
            if now.as_deref().map(|bytes| fs::hex(&fs::hash(bytes)))
                != Some(record.after_hash.clone())
            {
                return Err(UndoError::Changed);
            }
            let permit = Permit::mint(Action::Write {
                path: key.clone(),
                diff: String::new(),
                before: None,
            });
            let done = match &record.before {
                Some(text) => fs::write(&permit, &key, &record.path, text.as_bytes()),
                None => fs::remove(&permit, &key, &record.path),
            };
            done.map_err(|error| UndoError::Failed(error.to_string()))?;
            fs::forget_undo(&undo, session, &call);
            Ok(format!("Undone: {}", record.path.display()))
        })
        .await
        .map_err(|error| UndoError::Failed(error.to_string()))?
    }

    /// An edit that went ahead without a question still leaves its one line in the thread.
    async fn note_auto(&self, ctx: &ToolCtx, action: &Action, facts: &Facts<'_>) {
        let line = match action {
            Action::Write { path, diff, .. } => {
                let (added, removed) = counts(diff);
                let file = shown(path.as_str(), facts);
                if facts.mode == Mode::AutoEdits {
                    format!("Edited automatically: {file} +{added} -{removed}")
                } else {
                    format!("Applied: {file} +{added} -{removed}")
                }
            }
            Action::WriteBatch { files } => {
                let what = batch_words(files, facts);
                if facts.mode == Mode::AutoEdits {
                    format!("Saved automatically: {what}")
                } else {
                    format!("Saved {what}")
                }
            }
            Action::Read { .. } | Action::Command { .. } => return,
        };
        let _ = ctx
            .events
            .send(AgentEvent::PermissionSettled {
                id: uuid::Uuid::new_v4().to_string(),
                choice: Choice::Once,
                label: line,
            })
            .await;
    }

    async fn ask(
        &self,
        ctx: &ToolCtx,
        action: Action,
        choices: &'static [Choice],
        warning: Option<&'static str>,
        facts: &Facts<'_>,
    ) -> Result<Permit, Refused> {
        let id = uuid::Uuid::new_v4().to_string();
        let (answer, answered) = oneshot::channel();
        self.lock().insert(
            id.clone(),
            Waiting {
                session: ctx.session,
                choices,
                answer,
            },
        );
        let _tidy = Tidy {
            waiting: &self.waiting,
            id: id.clone(),
        };
        let asked = AgentEvent::PermissionAsked {
            id: id.clone(),
            tool: ctx.tool.clone(),
            summary: summary(&action, facts),
            detail: detail(&action),
            choices: choices.to_vec(),
            warning: ctx
                .warning
                .clone()
                .or_else(|| warning.map(str::to_owned)),
            files: asked_files(&action, facts),
        };
        if ctx.events.send(asked).await.is_err() {
            return Err(Refused::TimedOut);
        }
        let (answer, timed_out) = tokio::select! {
            answer = answered => (answer.ok(), false),
            () = tokio::time::sleep(self.patience) => (None, true),
            // He pressed Stop or closed the tab.
            () = ctx.events.closed() => (None, true),
        };
        let timed_out = timed_out || answer.is_none();
        let answer = answer.unwrap_or(Answer {
            choice: Choice::Deny,
            scope: Scope::File,
        });
        let is_folder = match &action {
            Action::Read { path } => Path::new(path.as_str()).is_dir(),
            _ => false,
        };
        let rows = grant_for(&action, answer, is_folder, facts);
        let kept = self
            .store
            .add_grants(ctx.session, rows.clone(), facts.now)
            .await;
        let mut line = label(&action, answer, &rows, timed_out, facts);
        if let Err(error) = kept {
            tracing::warn!(%error, "a chat grant could not be stored");
            line.push_str(" (only this once: the grant could not be saved)");
        }
        let _ = ctx
            .events
            .send(AgentEvent::PermissionSettled {
                id,
                choice: answer.choice,
                label: line,
            })
            .await;
        match answer.choice {
            Choice::Deny if timed_out => Err(Refused::TimedOut),
            Choice::Deny => Err(Refused::Denied),
            _ => Ok(Permit::mint(action)),
        }
    }
}

#[async_trait]
impl Gate for Permissions {
    async fn settle(&self, ctx: &ToolCtx, action: Action) -> Result<Permit, Refused> {
        let now = self.clock.now();
        let grants = self
            .store
            .live_grants(ctx.session, now)
            .await
            .map_err(|_| Refused::Rule("the grants could not be read"))?;
        let workdir = ctx.workdir.as_deref().and_then(|dir| key_of(dir).ok());
        let known = match &action {
            Action::Command { .. } => Some(self.command_facts(ctx.workdir.as_deref()).await),
            _ => None,
        };
        let mut facts = self.facts(workdir.as_ref(), ctx.mode, now);
        facts.commands = known.as_ref();
        match decide(&facts, &grants, &action) {
            Verdict::Allow => {
                self.note_auto(ctx, &action, &facts).await;
                Ok(Permit::mint(action))
            }
            Verdict::Refuse(why) => Err(Refused::Rule(why)),
            Verdict::Ask { choices, warning } => {
                self.ask(ctx, action, choices, warning, &facts).await
            }
        }
    }

    async fn allows_quietly(
        &self,
        ctx: &ToolCtx,
        action: Action,
        within: Option<&Permit>,
    ) -> Option<Permit> {
        if !matches!(action, Action::Read { .. }) {
            return None;
        }
        let now = self.clock.now();
        let workdir = ctx.workdir.as_deref().and_then(|dir| key_of(dir).ok());
        let facts = self.facts(workdir.as_ref(), ctx.mode, now);
        // The walk's own folder counts as a grant for this one check.
        let mut grants: Vec<Grant> = within
            .map(Permit::action)
            .and_then(|allowed| match allowed {
                Action::Read { path } => Some(Grant {
                    id: 0,
                    kind: GrantKind::Read,
                    prefix: path.to_string(),
                    expires_at: None,
                    created_at: now,
                    revoked_at: None,
                }),
                _ => None,
            })
            .into_iter()
            .collect();
        // Most files of a walk need no database: inside the working directory, or the folder.
        if decide(&facts, &grants, &action) == Verdict::Allow {
            return Some(Permit::mint(action));
        }
        grants.extend(self.store.live_grants(ctx.session, now).await.ok()?);
        (decide(&facts, &grants, &action) == Verdict::Allow).then(|| Permit::mint(action))
    }
}

#[cfg(test)]
mod tests;
