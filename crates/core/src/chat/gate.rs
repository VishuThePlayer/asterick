//! The gate every read, edit and command of a chat goes through, and the permit it hands back.
//!
//! The only functions that write a file or start a process take a `&Permit` and check it, so
//! nothing is changed or run that the gate did not allow.

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use super::paths::{PathKey, key_of};
use super::protected::path_reason;
use crate::tools::ToolCtx;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Read {
        path: PathKey,
    },
    /// `before` is the hash of the content the diff was made from; `None` for a new file.
    Write {
        path: PathKey,
        diff: String,
        before: Option<[u8; 32]>,
    },
    Command {
        line: String,
    },
    /// Several files written together (an artifact's Save to folder): one question for all.
    WriteBatch {
        files: Vec<BatchFile>,
    },
}

/// One file of a batch: as a single write, plus what the card needs to show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchFile {
    pub path: PathKey,
    /// The unified diff, or a one-line note for a picture.
    pub diff: String,
    pub before: Option<[u8; 32]>,
    pub binary: bool,
    pub bytes: usize,
}

impl BatchFile {
    /// This file as a single write, which every rule already knows.
    #[must_use]
    pub fn as_write(&self) -> Action {
        Action::Write {
            path: self.path.clone(),
            diff: self.diff.clone(),
            before: self.before,
        }
    }
}

/// What he can answer a question with. The server lists the ones each question offers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    Once,
    Hour,
    TwoHours,
    Always,
    Deny,
}

/// How wide a yes for a path is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    File,
    #[default]
    Folder,
    Workdir,
}

/// Proof that this exact action was allowed. It cannot be cloned or built outside `chat`.
#[derive(Debug)]
pub struct Permit {
    action: Action,
}

impl Permit {
    pub(in crate::chat) fn mint(action: Action) -> Self {
        Self { action }
    }

    #[cfg(test)]
    #[must_use]
    pub fn for_test(action: Action) -> Self {
        Self { action }
    }

    /// A read or a write of that path.
    #[must_use]
    pub fn covers_read(&self, path: &PathKey) -> bool {
        match &self.action {
            Action::Read { path: allowed } | Action::Write { path: allowed, .. } => allowed == path,
            Action::WriteBatch { files } => files.iter().any(|file| file.path == *path),
            Action::Command { .. } => false,
        }
    }

    #[must_use]
    pub fn covers_write(&self, path: &PathKey) -> bool {
        match &self.action {
            Action::Write { path: allowed, .. } => allowed == path,
            Action::WriteBatch { files } => files.iter().any(|file| file.path == *path),
            _ => false,
        }
    }

    #[must_use]
    pub fn covers_command(&self, line: &str) -> bool {
        matches!(&self.action, Action::Command { line: allowed } if allowed == line)
    }

    /// What was allowed.
    pub(in crate::chat) fn action(&self) -> &Action {
        &self.action
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Refused {
    #[error("the user said no. Do not try this again or another way; ask him what he wants")]
    Denied,
    #[error("nobody answered the question in time, so it was not done")]
    TimedOut,
    #[error("{0}")]
    Rule(&'static str),
}

#[async_trait]
pub trait Gate: Send + Sync {
    async fn settle(&self, ctx: &ToolCtx, action: Action) -> Result<Permit, Refused>;

    /// A permit only when the action goes ahead without asking him: what a walk (`glob`,
    /// `grep`) uses for each file it finds, so a walk never floods him with questions. `within`
    /// is the permit the walk's folder was read under; it counts for this one check.
    async fn allows_quietly(
        &self,
        _ctx: &ToolCtx,
        _action: Action,
        _within: Option<&Permit>,
    ) -> Option<Permit> {
        None
    }
}

/// What a read outside the working directory, or of a protected file, is told until he can be asked.
pub const NOT_YET: &str = "asking for other folders arrives with permissions";
/// What an edit or a command is told until he can be asked.
pub const NO_HANDS: &str = "editing files and running commands arrive with permissions";

/// The gate before permissions exist: a read inside the working directory that is not
/// protected is allowed, and everything else is refused without asking.
#[derive(Debug, Default)]
pub struct Closed {
    /// Asterick's own data and config.
    asterick: Vec<PathKey>,
}

impl Closed {
    #[must_use]
    pub fn new(asterick: Vec<PathKey>) -> Self {
        Self { asterick }
    }
}

#[async_trait]
impl Gate for Closed {
    async fn settle(&self, ctx: &ToolCtx, action: Action) -> Result<Permit, Refused> {
        let Action::Read { path } = &action else {
            return Err(Refused::Rule(NO_HANDS));
        };
        let root = ctx.workdir.as_deref().and_then(|dir| key_of(dir).ok());
        let inside = root.is_some_and(|root| path.is_under(root.as_str()));
        if inside && path_reason(path, &self.asterick).is_none() {
            Ok(Permit::mint(action))
        } else {
            Err(Refused::Rule(NOT_YET))
        }
    }

    async fn allows_quietly(
        &self,
        ctx: &ToolCtx,
        action: Action,
        _within: Option<&Permit>,
    ) -> Option<Permit> {
        self.settle(ctx, action).await.ok()
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::chat::paths::canon;

    #[tokio::test]
    async fn closed_reads_inside_the_workdir_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("asterick-gate-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (ctx, _events) = ToolCtx::for_test(Some(dir.clone()));
        let gate = Closed::default();
        let read = |given: &str| Action::Read {
            path: canon(&dir, given).unwrap(),
        };

        let permit = gate.settle(&ctx, read("src/main.rs")).await.unwrap();
        assert!(permit.covers_read(&canon(&dir, "src/main.rs").unwrap()));
        assert!(!permit.covers_write(&canon(&dir, "src/main.rs").unwrap()));
        for refused in [read(".env"), read("../outside.txt"), read("keys/server.pem")] {
            assert!(matches!(
                gate.settle(&ctx, refused).await,
                Err(Refused::Rule(NOT_YET))
            ));
        }
        let write = Action::Write {
            path: canon(&dir, "src/main.rs").unwrap(),
            diff: String::new(),
            before: None,
        };
        let command = Action::Command {
            line: "cargo test".into(),
        };
        for refused in [write, command] {
            assert!(matches!(
                gate.settle(&ctx, refused).await,
                Err(Refused::Rule(NO_HANDS))
            ));
        }

        // No working directory: no read either.
        let (bare, _events) = ToolCtx::for_test(None::<PathBuf>);
        assert!(gate.settle(&bare, read("src/main.rs")).await.is_err());
        // Asterick's own data is refused inside the workdir too.
        let own = Closed::new(vec![canon(&dir, "data").unwrap()]);
        assert!(own.settle(&ctx, read("data/asterick.db")).await.is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
