//! X Manager: the news and reply engines, the drafting agent and the checker that confirms a
//! post reached X.

use std::sync::Arc;
use std::time::Duration;

use asterick_core::ability::{Ability, Audience, BackgroundLoop, Harness, Manifest};
use asterick_core::autopilot::{DryHands, Hands, Settings};
use asterick_core::engine::authors::Schedule;
use asterick_core::engine::news::Source;
use asterick_core::store::{OwnHandle, StoreError};
use asterick_core::tasks::Handler;
use asterick_core::tasks::handlers::{self, Env};
use asterick_core::tools::{
    DraftStory, Drafts, NewsTop, PostStats, RememberRule, SaveDraft, Tool, XReadTimeline,
};
use asterick_core::xlab::publish::{Composer, ComposerPublisher};
use asterick_core::xlab::{self, X_MANAGER_PROMPT};
use async_trait::async_trait;
use tokio::sync::Notify;

use crate::config::Config;
use crate::scheduler;

pub struct XAbility {
    handle: OwnHandle,
    refresh_every: Option<Duration>,
    draft_every: Option<Duration>,
    sources: Vec<Source>,
    schedule: Schedule,
    /// Wakes the checker that looks for posts the user sent to X.
    checker: Arc<Notify>,
    /// What the autopilot may do, and how fast.
    autopilot: Settings,
    /// What presses and opens things on X when it is not Comma: the dry run's hands.
    dry: Option<DryHands>,
}

impl XAbility {
    pub fn new(config: &Config, handle: OwnHandle, schedule: Schedule) -> anyhow::Result<Self> {
        config.autopilot.validate().map_err(anyhow::Error::msg)?;
        asterick_core::autopilot::publish_settings(config.autopilot.clone());
        Ok(Self {
            handle,
            refresh_every: config.x.refresh_every(),
            draft_every: config.engine.draft_every(),
            sources: config.engine.sources(),
            schedule,
            checker: Arc::new(Notify::new()),
            autopilot: config.autopilot.clone(),
            dry: None,
        })
    }

    /// Swaps Comma's hands for the dry run's: nothing is pressed or opened on X.
    #[must_use]
    pub fn dry(mut self, hands: Option<DryHands>) -> Self {
        self.dry = hands;
        self
    }

    pub fn checker(&self) -> Arc<Notify> {
        Arc::clone(&self.checker)
    }
}

#[async_trait]
impl Ability for XAbility {
    fn manifest(&self) -> Manifest {
        Manifest {
            id: "x",
            session_kind: Some("x_manager"),
            skill_root: None,
        }
    }

    fn tools(&self, harness: &Harness) -> Vec<(Audience, Arc<dyn Tool>)> {
        let store = &harness.store;
        vec![
            (Audience::Workspace, Arc::new(NewsTop::new(store.clone()))),
            (
                Audience::Workspace,
                Arc::new(DraftStory::new(
                    harness.model.clone(),
                    harness.http.clone(),
                    store.clone(),
                    harness.skills.clone(),
                )),
            ),
            (Audience::Workspace, Arc::new(Drafts::new(store.clone()))),
            (
                Audience::Workspace,
                Arc::new(PostStats::new(store.clone(), self.handle.clone())),
            ),
            (
                Audience::Workspace,
                Arc::new(RememberRule::new(store.clone())),
            ),
            (
                Audience::Both,
                Arc::new(XReadTimeline::new(harness.bridge.clone(), store.clone())),
            ),
            (Audience::Chat, Arc::new(SaveDraft::new(store.clone()))),
        ]
    }

    fn prompt(&self) -> Option<String> {
        Some(X_MANAGER_PROMPT.to_owned())
    }

    async fn brief(&self, harness: &Harness) -> Result<String, StoreError> {
        xlab::state_brief(&harness.store, &self.handle).await
    }

    fn tasks(&self, harness: &Harness) -> Vec<Arc<dyn Handler>> {
        let background = harness.bridge.named("asterick-auto");
        let (hands, composer): (Arc<dyn Hands>, Arc<dyn Composer>) = match self.dry {
            Some(dry) => (Arc::new(dry), Arc::new(dry)),
            None => (
                Arc::new(background.clone()),
                Arc::new(harness.bridge.clone()),
            ),
        };
        let env = Env {
            hands,
            composer: composer.clone(),
            model: harness.model.clone(),
            store: harness.store.clone(),
            bridge: harness.bridge.clone(),
            background_bridge: background,
            http: harness.http.clone(),
            skills: harness.skills.clone(),
            handle: self.handle.clone(),
        };
        handlers::all(&env, Arc::new(ComposerPublisher::new(composer)))
    }

    fn loops(&self, harness: &Harness) -> Vec<BackgroundLoop> {
        // Background reads and interactive work use separate browser tabs, so a scheduled X
        // read never moves the page a chat is reading.
        let background = harness.bridge.named("asterick-auto");
        let store = &harness.store;
        let mut loops = Vec::new();
        if let Some(every) = self.refresh_every {
            loops.push(BackgroundLoop {
                name: "own posts",
                run: Box::pin(scheduler::own_posts_loop(store.clone(), every)),
            });
        }
        loops.push(BackgroundLoop {
            name: "post checker",
            run: Box::pin(scheduler::verify_loop(
                background.clone(),
                store.clone(),
                self.handle.clone(),
                self.checker.clone(),
            )),
        });
        loops.push(BackgroundLoop {
            name: "replies",
            run: Box::pin(scheduler::reply_loop(
                background.clone(),
                store.clone(),
                self.handle.clone(),
                self.schedule,
            )),
        });
        loops.push(BackgroundLoop {
            name: "news ingest",
            run: Box::pin(scheduler::ingest_loop(
                store.clone(),
                harness.http.clone(),
                background,
                self.handle.clone(),
                self.sources.clone(),
            )),
        });
        loops.push(BackgroundLoop {
            name: "autopilot",
            run: Box::pin(crate::autopilot::run(crate::autopilot::Autopilot {
                store: store.clone(),
                model: harness.model.clone(),
                hands: match self.dry {
                    Some(dry) => Arc::new(dry),
                    None => Arc::new(harness.bridge.named("asterick-auto")),
                },
                bridge: harness.bridge.named("asterick-auto"),
                http: harness.http.clone(),
                skills: harness.skills.clone(),
                handle: self.handle.clone(),
                settings: self.autopilot.clone(),
            })),
        });
        if let Some(every) = self.draft_every {
            loops.push(BackgroundLoop {
                name: "drafting",
                run: Box::pin(scheduler::engine_loop(store.clone(), every)),
            });
        }
        loops
    }
}
