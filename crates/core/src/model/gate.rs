//! One model at a time on one GPU. Every caller (engine, learning, chat, replies) goes through
//! this gate, which runs a single generation at once and leaves a pause after each, so
//! back-to-back work cannot overheat a laptop GPU.
//!
//! Callers wait in three lanes. The next generation goes to the highest lane, oldest first, and
//! a generation that is already running is never cancelled.

use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use futures_util::Stream;
use serde::Serialize;
use tokio::sync::watch;
use tokio::time::Instant;

use super::{ChatEvent, ChatRequest, ChatStream, ModelClient, ModelError};

/// Who is waiting for the model. A later variant goes first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Lane {
    /// Scheduled work nobody is watching.
    Background,
    /// A button the user pressed.
    User,
    /// A chat reply, where the user is reading the screen.
    Interactive,
}

/// Background work stays out of the way for this long after a chat reply, so follow-up messages
/// do not land behind a draft and the conversation stays in the model's single slot.
const CHAT_HOLD: Duration = Duration::from_secs(90);

/// How long to leave the GPU alone before starting `lane`'s work, given its temperature in °C.
/// A chat turn is a short burst, so it skips the pause while the GPU is cool; scheduled and
/// user-started work is long, so its pause grows with the heat.
fn pause_for(lane: Lane, temperature: Option<u32>) -> Duration {
    let seconds = match (lane, temperature) {
        (Lane::Interactive, Some(degrees)) if degrees < 85 => 0,
        (Lane::Interactive, Some(degrees)) if degrees < 93 => 5,
        (Lane::Interactive, _) => 15,
        (_, Some(degrees)) if degrees >= 90 => 60,
        (_, Some(degrees)) if degrees >= 80 => 30,
        (_, _) => 15,
    };
    Duration::from_secs(seconds)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GateEntry {
    pub id: u64,
    pub label: String,
    pub lane: Lane,
    pub since: DateTime<Utc>,
}

/// Who holds the model, who waits for it and when the current pause ends.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct GateSnapshot {
    pub running: Option<GateEntry>,
    pub cooling_until: Option<DateTime<Utc>>,
    /// In the order they will start.
    pub waiting: Vec<GateEntry>,
}

/// How fast the model is writing for Asterick's own requests.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Speed {
    pub state: SpeedState,
    /// Stream chunks per second of the generation in progress; one chunk is about one token.
    pub live_tok_s: Option<f64>,
    /// Tokens per second of the last finished generation, from the reported usage.
    pub last_tok_s: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SpeedState {
    Idle,
    /// Processing the prompt, before the first word.
    Reading,
    Generating,
}

struct Entry {
    entry: GateEntry,
    /// Set once the entry is next in line and its pause is running.
    cooling_until: Option<Instant>,
}

#[derive(Default)]
struct State {
    next_id: u64,
    running: Option<GateEntry>,
    waiting: Vec<Entry>,
    /// When the last generation finished; the next one waits `pause_for` after it.
    finished: Option<Instant>,
    chat_finished: Option<Instant>,
    first_chunk: Option<Instant>,
    chunks: u32,
    last_tok_s: Option<f64>,
}

impl State {
    fn is_held(&self, lane: Lane, now: Instant) -> bool {
        lane == Lane::Background
            && self
                .chat_finished
                .is_some_and(|finished| now < finished + CHAT_HOLD)
    }

    /// The position of the waiting entry that starts next, if any is allowed to.
    fn head(&self, now: Instant) -> Option<usize> {
        self.waiting
            .iter()
            .enumerate()
            .filter(|(_, waiting)| !self.is_held(waiting.entry.lane, now))
            .max_by_key(|(_, waiting)| (waiting.entry.lane, std::cmp::Reverse(waiting.entry.id)))
            .map(|(position, _)| position)
    }

    fn snapshot(&self, now: Instant) -> GateSnapshot {
        let mut waiting: Vec<&Entry> = self.waiting.iter().collect();
        waiting.sort_by_key(|entry| (std::cmp::Reverse(entry.entry.lane), entry.entry.id));
        let cooling = self
            .waiting
            .iter()
            .filter_map(|entry| entry.cooling_until)
            .find(|until| *until > now);
        GateSnapshot {
            running: self.running.clone(),
            cooling_until: cooling.map(|until| {
                Utc::now() + chrono::TimeDelta::from_std(until - now).unwrap_or_default()
            }),
            waiting: waiting
                .into_iter()
                .map(|entry| entry.entry.clone())
                .collect(),
        }
    }
}

struct Shared {
    state: Mutex<State>,
    changes: watch::Sender<GateSnapshot>,
    temperature: watch::Receiver<Option<u32>>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn publish(&self, state: &State) {
        self.changes.send_replace(state.snapshot(Instant::now()));
    }
}

/// A place in the queue, and later the right to generate. Dropping it, at any point, leaves the
/// queue or releases the model.
struct Slot {
    shared: Arc<Shared>,
    id: u64,
    lane: Lane,
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut state = self.shared.lock();
        state.waiting.retain(|entry| entry.entry.id != self.id);
        if state.running.as_ref().is_some_and(|run| run.id == self.id) {
            state.running = None;
            let now = Instant::now();
            state.finished = Some(now);
            if self.lane == Lane::Interactive {
                state.chat_finished = Some(now);
            }
            state.first_chunk = None;
            state.chunks = 0;
        }
        self.shared.publish(&state);
    }
}

/// What a caller does next while it waits for its turn.
enum Turn {
    Start,
    /// Check again at this time, or sooner if the queue changes.
    WaitUntil(Option<Instant>),
}

pub struct GatedModel {
    inner: Arc<dyn ModelClient>,
    shared: Arc<Shared>,
}

impl GatedModel {
    /// `temperature` is the GPU's, in °C; `None` while unknown, which gets the longest pause.
    #[must_use]
    pub fn new(inner: Arc<dyn ModelClient>, temperature: watch::Receiver<Option<u32>>) -> Self {
        Self {
            inner,
            shared: Arc::new(Shared {
                state: Mutex::new(State::default()),
                changes: watch::channel(GateSnapshot::default()).0,
                temperature,
            }),
        }
    }

    /// The queue as it is now, and every change to it.
    #[must_use]
    pub fn watch(&self) -> watch::Receiver<GateSnapshot> {
        self.shared.changes.subscribe()
    }

    #[must_use]
    pub fn speed(&self) -> Speed {
        let state = self.shared.lock();
        let live_tok_s = state.first_chunk.and_then(|first| {
            let seconds = first.elapsed().as_secs_f64();
            (seconds >= 0.5).then(|| f64::from(state.chunks) / seconds)
        });
        Speed {
            state: match (&state.running, state.first_chunk) {
                (None, _) => SpeedState::Idle,
                (Some(_), None) => SpeedState::Reading,
                (Some(_), Some(_)) => SpeedState::Generating,
            },
            live_tok_s,
            last_tok_s: state.last_tok_s,
        }
    }

    fn enqueue(&self, lane: Lane, label: &str) -> Slot {
        let mut state = self.shared.lock();
        state.next_id += 1;
        let id = state.next_id;
        state.waiting.push(Entry {
            entry: GateEntry {
                id,
                label: label.to_owned(),
                lane,
                since: Utc::now(),
            },
            cooling_until: None,
        });
        self.shared.publish(&state);
        Slot {
            shared: Arc::clone(&self.shared),
            id,
            lane,
        }
    }

    /// Starts `slot` when it is next in line and its pause is over.
    fn turn(&self, slot: &Slot) -> Turn {
        let mut state = self.shared.lock();
        let now = Instant::now();
        if state.running.is_some() {
            return Turn::WaitUntil(None);
        }
        let head = state
            .head(now)
            .filter(|&position| state.waiting[position].entry.id == slot.id);
        let Some(position) = head else {
            // A background entry held back by a chat has nothing to wait for but the hold.
            let hold_ends = state
                .chat_finished
                .filter(|_| state.is_held(slot.lane, now))
                .map(|finished| finished + CHAT_HOLD);
            // Overtaken while its pause was running, so it is no longer cooling.
            if let Some(entry) = state.waiting.iter_mut().find(|e| e.entry.id == slot.id)
                && entry.cooling_until.take().is_some()
            {
                self.shared.publish(&state);
            }
            return Turn::WaitUntil(hold_ends);
        };
        let pause = pause_for(slot.lane, *self.shared.temperature.borrow());
        let ready = state.finished.map_or(now, |finished| finished + pause);
        if now >= ready {
            let entry = state.waiting.remove(position);
            state.running = Some(entry.entry);
            self.shared.publish(&state);
            return Turn::Start;
        }
        if state.waiting[position].cooling_until != Some(ready) {
            state.waiting[position].cooling_until = Some(ready);
            self.shared.publish(&state);
        }
        Turn::WaitUntil(Some(ready))
    }

    async fn acquire(&self, lane: Lane, label: &str) -> Slot {
        let mut changes = self.shared.changes.subscribe();
        let mut temperature = self.shared.temperature.clone();
        let slot = self.enqueue(lane, label);
        loop {
            let until = match self.turn(&slot) {
                Turn::Start => return slot,
                Turn::WaitUntil(until) => until,
            };
            let deadline = async {
                match until {
                    Some(until) => tokio::time::sleep_until(until).await,
                    None => std::future::pending().await,
                }
            };
            // Both channels outlive this wait, so an error from either only means "look again".
            tokio::select! {
                _ = changes.changed() => {}
                _ = temperature.changed() => {}
                () = deadline => {}
            }
        }
    }
}

#[async_trait]
impl ModelClient for GatedModel {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let slot = self.acquire(request.lane, request.label).await;
        let stream = self.inner.chat(request).await?;
        Ok(Box::pin(Held {
            stream,
            slot,
            started: Instant::now(),
        }))
    }
}

/// Keeps the gate closed until the reply has been read to the end or dropped.
struct Held {
    stream: ChatStream,
    slot: Slot,
    started: Instant,
}

impl Held {
    fn note(&self, event: &ChatEvent) {
        let mut state = self.slot.shared.lock();
        match event {
            ChatEvent::TextDelta(_) => {
                state.first_chunk.get_or_insert_with(Instant::now);
                state.chunks += 1;
            }
            ChatEvent::Done {
                usage: Some(usage), ..
            } => {
                let seconds = state
                    .first_chunk
                    .unwrap_or(self.started)
                    .elapsed()
                    .as_secs_f64();
                if seconds > 0.0 {
                    state.last_tok_s = Some(f64::from(usage.completion_tokens) / seconds);
                }
            }
            _ => {}
        }
    }
}

impl Stream for Held {
    type Item = Result<ChatEvent, ModelError>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let item = self.stream.as_mut().poll_next(context);
        if let Poll::Ready(Some(Ok(event))) = &item {
            self.note(event);
        }
        item
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures_util::{StreamExt, stream};

    use super::*;
    use crate::model::{FinishReason, Message};

    /// Counts how many replies are being generated at once and records the order they started.
    struct Busy {
        running: Arc<AtomicUsize>,
        peak: Arc<AtomicUsize>,
        started: Arc<Mutex<Vec<String>>>,
    }

    #[async_trait]
    impl ModelClient for Busy {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let now = self.running.fetch_add(1, Ordering::SeqCst) + 1;
            self.peak.fetch_max(now, Ordering::SeqCst);
            self.started.lock().unwrap().push(request.label.to_owned());
            tokio::time::sleep(Duration::from_millis(20)).await;
            self.running.fetch_sub(1, Ordering::SeqCst);
            let done = ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: None,
            };
            Ok(Box::pin(stream::iter([Ok(done)])))
        }
    }

    struct Rig {
        gate: Arc<GatedModel>,
        peak: Arc<AtomicUsize>,
        started: Arc<Mutex<Vec<String>>>,
        temperature: watch::Sender<Option<u32>>,
    }

    fn rig(temperature: Option<u32>) -> Rig {
        let peak = Arc::new(AtomicUsize::new(0));
        let started = Arc::new(Mutex::new(Vec::new()));
        let busy = Busy {
            running: Arc::new(AtomicUsize::new(0)),
            peak: Arc::clone(&peak),
            started: Arc::clone(&started),
        };
        let (sender, receiver) = watch::channel(temperature);
        Rig {
            gate: Arc::new(GatedModel::new(Arc::new(busy), receiver)),
            peak,
            started,
            temperature: sender,
        }
    }

    /// Runs one generation to its end and returns when it started.
    async fn generate(gate: Arc<GatedModel>, lane: Lane, label: &'static str) -> Instant {
        let messages = [Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 1,
            json: false,
            schema: None,
            lane,
            label,
            task: crate::model::Purpose::Other,
            pin: None,
            thinking: None,
        };
        let mut stream = gate.chat(request).await.unwrap();
        let started = Instant::now();
        while stream.next().await.is_some() {}
        started
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_callers_take_turns() {
        let rig = rig(Some(70));
        let calls = (0..4).map(|_| tokio::spawn(generate(Arc::clone(&rig.gate), Lane::User, "x")));
        for call in calls.collect::<Vec<_>>() {
            call.await.unwrap();
        }
        assert_eq!(rig.peak.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn the_highest_lane_starts_first_without_cancelling_the_running_one() {
        let rig = rig(Some(70));
        let first = tokio::spawn(generate(Arc::clone(&rig.gate), Lane::Background, "running"));
        tokio::time::sleep(Duration::from_millis(5)).await;
        let queued = [
            (Lane::Background, "background"),
            (Lane::User, "user"),
            (Lane::Interactive, "interactive"),
        ]
        .map(|(lane, label)| tokio::spawn(generate(Arc::clone(&rig.gate), lane, label)));
        first.await.unwrap();
        for call in queued {
            call.await.unwrap();
        }
        assert_eq!(
            *rig.started.lock().unwrap(),
            ["running", "interactive", "user", "background"]
        );
        assert_eq!(rig.peak.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn the_snapshot_lists_the_queue_in_start_order() {
        let rig = rig(Some(70));
        let mut changes = rig.gate.watch();
        let first = tokio::spawn(generate(Arc::clone(&rig.gate), Lane::User, "first"));
        tokio::time::sleep(Duration::from_millis(5)).await;
        let others = [(Lane::Background, "later"), (Lane::Interactive, "chat")]
            .map(|(lane, label)| tokio::spawn(generate(Arc::clone(&rig.gate), lane, label)));
        tokio::time::sleep(Duration::from_millis(5)).await;

        assert!(changes.has_changed().unwrap());
        let snapshot = changes.borrow_and_update().clone();
        assert_eq!(snapshot.running.unwrap().label, "first");
        let waiting: Vec<_> = snapshot.waiting.iter().map(|e| e.label.as_str()).collect();
        assert_eq!(waiting, ["chat", "later"]);

        first.await.unwrap();
        // The chat is next, and its pause is the cool-GPU zero, so it is not cooling.
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert!(rig.gate.watch().borrow().cooling_until.is_none());
        for call in others {
            call.await.unwrap();
        }
        assert_eq!(rig.gate.watch().borrow().clone(), GateSnapshot::default());
    }

    #[test]
    fn the_pause_follows_the_lane_and_the_temperature() {
        let seconds = |lane, degrees| pause_for(lane, degrees).as_secs();
        assert_eq!(seconds(Lane::Interactive, Some(70)), 0);
        assert_eq!(seconds(Lane::Interactive, Some(88)), 5);
        assert_eq!(seconds(Lane::Interactive, Some(95)), 15);
        assert_eq!(seconds(Lane::Interactive, None), 15);
        assert_eq!(seconds(Lane::Background, Some(70)), 15);
        assert_eq!(seconds(Lane::Background, Some(85)), 30);
        assert_eq!(seconds(Lane::Background, Some(92)), 60);
        assert_eq!(seconds(Lane::User, Some(85)), 30);
        assert_eq!(seconds(Lane::Background, None), 15);
    }

    #[tokio::test(start_paused = true)]
    async fn a_chat_step_on_a_cool_gpu_does_not_wait_between_steps() {
        let rig = rig(Some(70));
        let first = generate(Arc::clone(&rig.gate), Lane::Interactive, "step 1").await;
        let second = generate(Arc::clone(&rig.gate), Lane::Interactive, "step 2").await;
        assert!(second - first < Duration::from_secs(1));

        rig.temperature.send_replace(Some(88));
        let third = generate(Arc::clone(&rig.gate), Lane::Interactive, "step 3").await;
        assert!(third - second >= Duration::from_secs(5));
    }

    #[tokio::test(start_paused = true)]
    async fn background_work_waits_ninety_seconds_after_a_chat_reply() {
        let rig = rig(Some(70));
        generate(Arc::clone(&rig.gate), Lane::Interactive, "chat").await;
        let replied = Instant::now();
        tokio::time::sleep(Duration::from_secs(10)).await;

        let started = generate(Arc::clone(&rig.gate), Lane::Background, "draft").await;
        assert!(started - replied >= Duration::from_secs(90));

        // The hold does not apply to a button the user pressed.
        generate(Arc::clone(&rig.gate), Lane::Interactive, "chat").await;
        let replied = Instant::now();
        let started = generate(Arc::clone(&rig.gate), Lane::User, "button").await;
        assert!(started - replied < Duration::from_secs(60));
    }
}
