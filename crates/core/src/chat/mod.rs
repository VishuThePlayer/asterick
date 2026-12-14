//! What a chat may do with files and commands: its mode, the paths it compares, the paths that
//! always ask, and the gate every read, edit and command goes through.

pub mod claims;
pub mod commands;
pub mod gate;
pub mod paths;
pub mod permissions;
pub mod protected;

use serde::{Deserialize, Serialize};

use crate::tools::Effect;

pub use gate::{Action, Choice, Closed, Gate, Permit, Refused, Scope};
pub use paths::{PathError, PathKey, canon, key_of};
pub use permissions::{Answer, AnswerError, Clock, Permissions, SystemClock, UndoError};
pub use protected::{is_own, path_reason, write_reason};

/// How much a chat may do on its own. He sets it; no tool can and the model's words never do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Reads inside the working directory go ahead; everything else asks.
    #[default]
    Ask,
    /// Read and propose a plan; no edit and no command.
    Plan,
    /// As Ask, except that an edit inside the working directory that is not protected goes ahead.
    AutoEdits,
}

impl Mode {
    /// How the mode is stored.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Ask => "ask",
            Mode::Plan => "plan",
            Mode::AutoEdits => "auto_edits",
        }
    }

    /// The stored mode; anything unknown reads as Ask.
    #[must_use]
    pub fn from_stored(text: &str) -> Self {
        match text {
            "plan" => Mode::Plan,
            "auto_edits" => Mode::AutoEdits,
            _ => Mode::Ask,
        }
    }

    /// Plan mode has no hands: only tools that read are offered or run.
    #[must_use]
    pub fn permits(self, effect: Effect) -> bool {
        self != Mode::Plan || effect == Effect::Read
    }
}

/// What a chat builds with, from the Build chip. Artifact: complete files in the answer, to look
/// at, preview and save with one click (no folder needed; thinking High works). Files: the tools
/// write into the working folder as they go. Auto picks per request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Build {
    #[default]
    Auto,
    Artifact,
    Files,
}

impl Build {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Build::Auto => "auto",
            Build::Artifact => "artifact",
            Build::Files => "files",
        }
    }

    /// The stored choice; anything unknown reads as Auto.
    #[must_use]
    pub fn from_stored(text: &str) -> Self {
        match text {
            "artifact" => Build::Artifact,
            "files" => Build::Files,
            _ => Build::Auto,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_mode_permits_reads_only() {
        for effect in [Effect::Read, Effect::Change, Effect::Edit, Effect::Run] {
            assert!(Mode::Ask.permits(effect));
            assert!(Mode::AutoEdits.permits(effect));
            assert_eq!(Mode::Plan.permits(effect), effect == Effect::Read);
        }
    }
}
