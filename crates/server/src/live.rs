//! Chat runs in flight, by session, so a page opened or reloaded mid-turn can watch the rest.
//!
//! A run belongs to the server, not to the request that started it: it goes on when that client
//! leaves, and ends when the agent is done or when Stop asks it to. Every watcher, the starting
//! request included, reads the same events; one that attaches later is first given what it missed.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use asterick_core::agent::AgentEvent;
use asterick_core::store::SessionId;
use chrono::{DateTime, Utc};
use serde::Serialize;
use tokio::sync::{Notify, broadcast, mpsc};

/// How far a slow watcher may fall behind before its stream ends; it attaches again and is replayed.
const BACKLOG: usize = 1024;

/// What a page attaching to a run learns before its events.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Head {
    /// The message that started the run; none when it carries on the last reply.
    pub user: Option<String>,
    /// How many stored messages came before the run. The rest are drawn from its events.
    pub before: usize,
    pub started_at: DateTime<Utc>,
    /// When the run last said anything, for the "Writing… 1:20" of a long silent step.
    pub quiet_since: DateTime<Utc>,
}

/// A run starting or ending on a session, for `/api/events`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct RunNotice {
    pub session: SessionId,
    pub running: bool,
}

/// A second run on a session that already has one.
#[derive(Debug, thiserror::Error)]
#[error("this chat is still answering; stop it before sending another message")]
pub struct Busy;

struct Entry {
    /// Tells this run from a later one on the same session.
    id: u64,
    head: Head,
    /// Every event so far, with runs of text and command output joined.
    log: Vec<AgentEvent>,
    sender: broadcast::Sender<AgentEvent>,
    stop: Arc<Notify>,
}

/// One attachment: what the run was, what it has said, and the rest as it comes.
pub struct Attached {
    pub head: Head,
    pub replay: Vec<AgentEvent>,
    pub events: broadcast::Receiver<AgentEvent>,
}

pub struct LiveRuns {
    runs: Mutex<HashMap<SessionId, Entry>>,
    next: AtomicU64,
    notices: broadcast::Sender<RunNotice>,
}

impl Default for LiveRuns {
    fn default() -> Self {
        Self {
            runs: Mutex::new(HashMap::new()),
            next: AtomicU64::new(0),
            notices: broadcast::channel(64).0,
        }
    }
}

impl LiveRuns {
    fn runs(&self) -> MutexGuard<'_, HashMap<SessionId, Entry>> {
        // The map stays whole even if a holder panicked: every change to it is one statement.
        self.runs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes over the agent's `events` for `session` and returns the starter's subscription.
    pub fn start(
        self: &Arc<Self>,
        session: SessionId,
        user: Option<String>,
        before: usize,
        events: mpsc::Receiver<AgentEvent>,
    ) -> Result<broadcast::Receiver<AgentEvent>, Busy> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let stop = Arc::new(Notify::new());
        let subscription = {
            let mut runs = self.runs();
            if runs.contains_key(&session) {
                return Err(Busy);
            }
            let now = Utc::now();
            let (sender, subscription) = broadcast::channel(BACKLOG);
            runs.insert(
                session,
                Entry {
                    id,
                    head: Head {
                        user,
                        before,
                        started_at: now,
                        quiet_since: now,
                    },
                    log: Vec::new(),
                    sender,
                    stop: Arc::clone(&stop),
                },
            );
            subscription
        };
        let _ = self.notices.send(RunNotice {
            session,
            running: true,
        });
        let runs = Arc::clone(self);
        tokio::spawn(async move { runs.forward(session, id, events, &stop).await });
        Ok(subscription)
    }

    async fn forward(
        &self,
        session: SessionId,
        id: u64,
        mut events: mpsc::Receiver<AgentEvent>,
        stop: &Notify,
    ) {
        loop {
            tokio::select! {
                event = events.recv() => match event {
                    Some(event) => self.push(session, id, event),
                    None => break,
                },
                // Dropping the agent's receiver is what stops it, as a client leaving used to.
                () = stop.notified() => break,
            }
        }
        self.end(session, id);
    }

    fn push(&self, session: SessionId, id: u64, event: AgentEvent) {
        let mut runs = self.runs();
        let Some(entry) = runs.get_mut(&session).filter(|entry| entry.id == id) else {
            return;
        };
        entry.head.quiet_since = Utc::now();
        // No watcher is fine: the run goes on, and a page that comes later is replayed.
        let _ = entry.sender.send(event.clone());
        join(&mut entry.log, event);
    }

    /// Drops the run, which closes every watcher's stream.
    fn end(&self, session: SessionId, id: u64) {
        let ended = {
            let mut runs = self.runs();
            let ours = runs.get(&session).is_some_and(|entry| entry.id == id);
            ours && runs.remove(&session).is_some()
        };
        if ended {
            let _ = self.notices.send(RunNotice {
                session,
                running: false,
            });
        }
    }

    /// What a page opening `session` mid-run needs; none when nothing is running there.
    pub fn attach(&self, session: SessionId) -> Option<Attached> {
        let runs = self.runs();
        let entry = runs.get(&session)?;
        Some(Attached {
            head: entry.head.clone(),
            replay: entry.log.clone(),
            events: entry.sender.subscribe(),
        })
    }

    /// Stops the run on `session`; false when there was none.
    pub fn stop(&self, session: SessionId) -> bool {
        let stop = self
            .runs()
            .get(&session)
            .map(|entry| Arc::clone(&entry.stop));
        stop.is_some_and(|stop| {
            stop.notify_one();
            true
        })
    }

    pub fn notices(&self) -> broadcast::Receiver<RunNotice> {
        self.notices.subscribe()
    }
}

/// Appends `event`, joining it to the last one when both are text, or output of the same command.
fn join(log: &mut Vec<AgentEvent>, event: AgentEvent) {
    match (log.last_mut(), event) {
        (Some(AgentEvent::TextDelta { text }), AgentEvent::TextDelta { text: more }) => {
            text.push_str(&more);
        }
        (
            Some(AgentEvent::CommandOutput { id, chunk }),
            AgentEvent::CommandOutput {
                id: same,
                chunk: more,
            },
        ) if *id == same => chunk.push_str(&more),
        (_, event) => log.push(event),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn session(id: i64) -> SessionId {
        serde_json::from_value(serde_json::json!(id)).unwrap()
    }

    fn text(text: &str) -> AgentEvent {
        AgentEvent::TextDelta { text: text.into() }
    }

    async fn ended(runs: &LiveRuns, session: SessionId) {
        for _ in 0..100 {
            if runs.attach(session).is_none() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the run did not end");
    }

    #[tokio::test]
    async fn a_page_that_comes_mid_run_is_given_what_it_missed_then_the_rest() {
        let runs = Arc::new(LiveRuns::default());
        let session = session(7);
        let mut notices = runs.notices();
        let (agent, events) = mpsc::channel(8);
        let mut starter = runs.start(session, Some("hi".into()), 3, events).unwrap();
        assert!(matches!(
            runs.start(session, None, 0, mpsc::channel(1).1),
            Err(Busy)
        ));
        assert_eq!(
            notices.recv().await.unwrap(),
            RunNotice {
                session,
                running: true
            }
        );

        agent.send(text("Hel")).await.unwrap();
        agent.send(text("lo")).await.unwrap();
        assert_eq!(starter.recv().await.unwrap(), text("Hel"));
        assert_eq!(starter.recv().await.unwrap(), text("lo"));

        let mut late = runs.attach(session).unwrap();
        assert_eq!(late.head.user.as_deref(), Some("hi"));
        assert_eq!(late.head.before, 3);
        assert_eq!(
            late.replay,
            vec![text("Hello")],
            "the text so far comes as one event"
        );

        // The starter leaving does not stop the run.
        drop(starter);
        let finished = AgentEvent::Finished {
            tokens_per_second: None,
        };
        agent.send(finished.clone()).await.unwrap();
        assert_eq!(late.events.recv().await.unwrap(), finished);

        drop(agent);
        assert!(
            late.events.recv().await.is_err(),
            "the stream closes when the run ends"
        );
        ended(&runs, session).await;
        assert_eq!(
            notices.recv().await.unwrap(),
            RunNotice {
                session,
                running: false
            }
        );
        assert!(!runs.stop(session));
    }

    #[tokio::test]
    async fn stop_lets_go_of_the_agent_and_frees_the_chat() {
        let runs = Arc::new(LiveRuns::default());
        let session = session(8);
        let (agent, events) = mpsc::channel(8);
        let mut watcher = runs.start(session, None, 0, events).unwrap();
        assert!(runs.stop(session));
        assert!(watcher.recv().await.is_err());
        ended(&runs, session).await;
        assert!(
            agent.send(text("more")).await.is_err(),
            "the agent sees it was stopped"
        );
        assert!(runs.start(session, None, 0, mpsc::channel(1).1).is_ok());
    }

    #[test]
    fn output_of_one_command_is_joined_but_not_of_two() {
        let output = |id: &str, chunk: &str| AgentEvent::CommandOutput {
            id: id.into(),
            chunk: chunk.into(),
        };
        let mut log = Vec::new();
        for event in [
            output("a", "1"),
            output("a", "2"),
            output("b", "3"),
            text("x"),
        ] {
            join(&mut log, event);
        }
        assert_eq!(log, vec![output("a", "12"), output("b", "3"), text("x")]);
    }
}
