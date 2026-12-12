//! The work done for one item, recorded as it happens: a step per read, picture description,
//! write, check, second reading, press and pause, each with the model calls that served it.
//!
//! The item is held in a task-local, so no engine function gains a parameter. Inside a [`scope`]
//! steps run one after another; a model call made from a spawned task still works, it only loses
//! its step. Recording never fails the work: a step that cannot be written is logged and dropped.

use std::future::Future;
use std::sync::{Mutex, PoisonError};

use chrono::Utc;
use serde::Serialize;

use crate::store::Store;

/// What kind of work a step is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Read,
    Vision,
    Writer,
    Checks,
    Review,
    Reader,
    Action,
    Pause,
}

impl Kind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Vision => "vision",
            Self::Writer => "writer",
            Self::Checks => "checks",
            Self::Review => "review",
            Self::Reader => "reader",
            Self::Action => "action",
            Self::Pause => "pause",
        }
    }
}

/// How a step ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Ok,
    Failed,
    Skipped,
}

impl State {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
        }
    }

    /// Passed when `ok`, failed otherwise.
    #[must_use]
    pub fn of(ok: bool) -> Self {
        if ok { Self::Ok } else { Self::Failed }
    }
}

/// One thing a step produced: an option, a check, a description.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    /// Passed or kept; `None` when it is neither.
    pub ok: Option<bool>,
    pub label: String,
    pub text: String,
}

impl Line {
    #[must_use]
    pub fn new(ok: Option<bool>, label: impl Into<String>, text: impl Into<String>) -> Self {
        Self {
            ok,
            label: label.into(),
            text: text.into(),
        }
    }
}

struct Trace {
    store: Store,
    id: String,
    run: i64,
    now: Mutex<Now>,
}

/// Where the pass is: its write round and its open step.
#[derive(Default)]
struct Now {
    round: Option<u32>,
    step: Option<i64>,
}

tokio::task_local! {
    static CURRENT: Trace;
}

fn with_now<T>(work: impl FnOnce(&mut Now) -> T) -> Option<T> {
    CURRENT
        .try_with(|trace| work(&mut trace.now.lock().unwrap_or_else(PoisonError::into_inner)))
        .ok()
}

/// The store, item and run of the pass, and the round steps begun now belong to.
fn context() -> Option<(Store, String, i64, Option<u32>)> {
    CURRENT
        .try_with(|trace| {
            let round = trace
                .now
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .round;
            (trace.store.clone(), trace.id.clone(), trace.run, round)
        })
        .ok()
}

/// Runs `work` as one pass over the item `id`. Steps and model calls inside it are recorded. A
/// scope inside another records under the inner item until it ends.
pub async fn scope<F: Future>(store: &Store, id: String, work: F) -> F::Output {
    let trace = Trace {
        store: store.clone(),
        id,
        run: Utc::now().timestamp_millis(),
        now: Mutex::new(Now::default()),
    };
    CURRENT.scope(trace, work).await
}

/// Steps begun from now on belong to write round `n`.
pub fn round(n: u32) {
    with_now(|now| now.round = Some(n));
}

/// An open step. Model calls are stamped with it until the next [`begin`] or its end.
#[must_use = "a step that is never ended reads as unfinished"]
pub struct Step {
    id: Option<i64>,
    store: Option<Store>,
}

/// Opens a step. A no-op outside a scope.
pub async fn begin(kind: Kind) -> Step {
    let Some((store, trace, run, round)) = context() else {
        return Step {
            id: None,
            store: None,
        };
    };
    let id = match store.begin_step(trace, run, round, kind.as_str()).await {
        Ok(id) => Some(id),
        Err(error) => {
            tracing::warn!(%error, "cannot record a step");
            None
        }
    };
    with_now(|now| now.step = id);
    Step {
        id,
        store: Some(store),
    }
}

impl Step {
    /// The step's row, when it has one.
    #[must_use]
    pub fn id(&self) -> Option<i64> {
        self.id
    }

    /// Ends the step with what it produced.
    pub async fn end(
        self,
        state: State,
        summary: impl Into<String>,
        fail: Option<&str>,
        lines: Vec<Line>,
    ) {
        let (Some(id), Some(store)) = (self.id, self.store) else {
            return;
        };
        with_now(|now| {
            if now.step == Some(id) {
                now.step = None;
            }
        });
        let ended = store
            .end_step(
                id,
                state.as_str(),
                summary.into(),
                fail.map(str::to_owned),
                lines,
            )
            .await;
        if let Err(error) = ended {
            tracing::warn!(%error, "cannot finish a step");
        }
    }
}

/// A step with no duration, outside any round: an action or a pause. It does not take over the
/// model calls.
pub async fn event(kind: Kind, state: State, summary: impl Into<String>) {
    let Some((store, trace, run, _)) = context() else {
        return;
    };
    let added = store
        .add_event_step(trace, run, kind.as_str(), state.as_str(), summary.into())
        .await;
    if let Err(error) = added {
        tracing::warn!(%error, "cannot record a step");
    }
}

/// The open step, for the router.
#[must_use]
pub fn step_id() -> Option<i64> {
    with_now(|now| now.step).flatten()
}

/// One fallback line on the open step: a key left alone, a provider passed over.
pub async fn fallback(text: String) {
    let Some(step) = step_id() else {
        return;
    };
    let Some((store, ..)) = context() else {
        return;
    };
    if let Err(error) = store.add_step_fallback(step, text).await {
        tracing::warn!(%error, "cannot record a fallback");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn steps_inside_a_scope_are_recorded_in_order_with_their_rounds() {
        let store = Store::open_in_memory().unwrap();
        // Outside a scope nothing is written and nothing breaks.
        begin(Kind::Read)
            .await
            .end(State::Ok, "x", None, vec![])
            .await;
        assert_eq!(step_id(), None);
        scope(&store, "reply:1".into(), async {
            let read = begin(Kind::Read).await;
            assert!(step_id().is_some());
            read.end(State::Ok, "@a's profile", None, vec![]).await;
            assert_eq!(step_id(), None);
            round(1);
            let writer = begin(Kind::Writer).await;
            fallback("Gemini · m (key 1) rate limited, left alone for 60 s".into()).await;
            writer
                .end(
                    State::Failed,
                    "Every option broke your rules",
                    Some("clean"),
                    vec![Line::new(Some(false), "add", "text")],
                )
                .await;
            event(Kind::Action, State::Skipped, "Skipped: too old").await;
        })
        .await;
        let steps = store.steps_of(vec!["reply:1".into()]).await.unwrap();
        assert_eq!(steps.len(), 3);
        assert_eq!(steps[0].kind, "read");
        assert_eq!(steps[0].round, None);
        assert_eq!(steps[1].round, Some(1));
        assert_eq!(steps[1].fail.as_deref(), Some("clean"));
        assert_eq!(steps[1].fallbacks.len(), 1);
        assert_eq!(steps[1].lines[0].label, "add");
        assert_eq!(steps[2].round, None, "an action is outside the rounds");
        assert_eq!(steps[0].run, steps[2].run);
    }
}
