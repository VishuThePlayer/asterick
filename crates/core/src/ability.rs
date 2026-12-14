//! Abilities: workspaces with their own screen, prompt, tools, loops and data.
//!
//! X Manager and Job Manager are abilities. An ability describes itself here and the server
//! mounts it, so adding one does not change the agent loop.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use async_trait::async_trait;

use crate::bridge::BridgeClient;
use crate::context::Budget;
use crate::model::ModelClient;
use crate::skills::SkillLibrary;
use crate::store::{Store, StoreError};
use crate::tasks::Handler;
use crate::tools::Tool;

/// What every ability is built from.
#[derive(Clone)]
pub struct Harness {
    pub model: Arc<dyn ModelClient>,
    pub store: Store,
    pub bridge: BridgeClient,
    pub http: reqwest::Client,
    pub skills: Arc<SkillLibrary>,
    pub budget: Budget,
    pub max_steps: u32,
    /// What every agent's file and command tools go through.
    pub gate: Arc<dyn crate::chat::Gate>,
    /// Pictures in chat; none when no image model is on the image route.
    pub images: Option<Arc<crate::images::ChatImages>>,
    /// Where the content before each chat edit is kept for his Undo button.
    pub undo: PathBuf,
    /// The chat's background processes (servers, watchers, tunnels); none where they are not offered.
    pub processes: Option<Arc<crate::tools::Processes>>,
}

pub struct Manifest {
    /// `x` or `jobs`: the skills that name this ability in their frontmatter belong to it.
    pub id: &'static str,
    /// The chat sessions this ability's agent answers; `None` when it has no agent in Rust.
    pub session_kind: Option<&'static str>,
    /// Where the ability's own skills live, when it has a folder of them.
    pub skill_root: Option<PathBuf>,
}

/// Who is given a tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    /// The ability's own agent.
    Workspace,
    /// The general chat.
    Chat,
    Both,
}

pub struct BackgroundLoop {
    pub name: &'static str,
    pub run: Pin<Box<dyn Future<Output = ()> + Send>>,
}

#[async_trait]
pub trait Ability: Send + Sync {
    fn manifest(&self) -> Manifest;

    fn tools(&self, _harness: &Harness) -> Vec<(Audience, Arc<dyn Tool>)> {
        Vec::new()
    }

    /// The workspace agent's prompt, `None` when the ability has no agent in Rust.
    fn prompt(&self) -> Option<String> {
        None
    }

    /// The note sent last in a run, so the model server's prompt cache holds.
    async fn brief(&self, _harness: &Harness) -> Result<String, StoreError> {
        Ok(String::new())
    }

    fn loops(&self, _harness: &Harness) -> Vec<BackgroundLoop> {
        Vec::new()
    }

    /// The kinds of task this ability runs for the task runner.
    fn tasks(&self, _harness: &Harness) -> Vec<Arc<dyn Handler>> {
        Vec::new()
    }
}
