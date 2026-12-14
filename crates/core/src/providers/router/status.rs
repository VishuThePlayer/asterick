//! What the routing page shows for each step of a route: whether it can take work now and why
//! not, its quota, and what the ledger says it did. Built from the same tests the router makes,
//! so the page and the router cannot disagree.

use chrono::{DateTime, TimeDelta, Utc};
use serde::Serialize;

use super::{CapWindow, Hop, HopSpec, Provider, Purpose, Router, room_in, spec_text};
use crate::providers::day;
use crate::store::{Score, StepLedger};

/// Whether a step can take work now. `Ready` means it has what it needs and nothing holds it
/// back, not that it was asked lately.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StepState {
    Ready,
    NoKey,
    KeyRefused,
    Cooling {
        until: DateTime<Utc>,
    },
    Capped {
        window: CapWindow,
        resets_at: Option<DateTime<Utc>>,
    },
    QuotaOut {
        resets_at: DateTime<Utc>,
    },
    Down {
        why: String,
    },
    Off,
    /// Gemini's web chat through Relay: Comma paces it and its limit is not known here.
    Paced,
}

impl StepState {
    /// Whether the router would hand it the next call.
    #[must_use]
    pub fn takes_work(&self) -> bool {
        matches!(self, Self::Ready | Self::Paced)
    }
}

/// How much of a step's tightest limit is used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Quota {
    pub used: u64,
    pub limit: u64,
    pub window: CapWindow,
    pub resets_at: Option<DateTime<Utc>>,
}

/// The last failure, in the words the work steps use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StepError {
    pub at: DateTime<Utc>,
    pub words: String,
}

/// How often the router passed a step over for one job since start, and the last reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Skipped {
    pub count: u64,
    pub last_reason: String,
    pub last_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StepStatus {
    pub step: String,
    pub state: StepState,
    pub quota: Option<Quota>,
    pub last_ok: Option<DateTime<Utc>>,
    pub last_error: Option<StepError>,
    pub calls_24h: i64,
    pub failures_24h: i64,
    pub latency_ms: Option<i64>,
    /// Days of the last five it was turned away for being full.
    pub dry_days: i64,
    pub skipped: Option<Skipped>,
    /// Measured scores only; `None` is unmeasured. Filled in by the caller.
    pub score: Option<Score>,
}

/// A ledger outcome in the work steps' words.
fn outcome_words(provider: Provider, outcome: &str) -> String {
    match outcome {
        "rate_limited" => "rate limited".to_owned(),
        "server_error" => "had a server error".to_owned(),
        "timeout" => "timed out".to_owned(),
        "down" if matches!(provider, Provider::Glm | Provider::Relay | Provider::Comma) => {
            "was not running".to_owned()
        }
        "down" => "could not be reached".to_owned(),
        _ => "refused the request".to_owned(),
    }
}

/// A Relay that could not be reached this recently, and has not answered since, is down.
const DOWN_FOR: TimeDelta = TimeDelta::minutes(10);

impl Router {
    /// Every step of `task`'s route as stored, the local model included while it is off, with
    /// its state now. `local_up` is the status probe's word on the local model server.
    pub async fn route_status(&self, task: Purpose, local_up: bool) -> Vec<StepStatus> {
        let table = self.table();
        let mut rows = Vec::new();
        for spec in table.listed(task) {
            rows.push(self.step_status(task, spec, local_up).await);
        }
        rows
    }

    /// One step's state now, for `task` work.
    pub async fn step_status(&self, task: Purpose, spec: &HopSpec, local_up: bool) -> StepStatus {
        let hop = self.hop(spec);
        let now = Utc::now();
        let ledger = self
            .store
            .step_ledger(
                hop.provider.as_str().to_owned(),
                hop.model.clone(),
                task.as_str().to_owned(),
                now - TimeDelta::hours(24),
            )
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(%error, "cannot read the provider ledger for the routing page");
                StepLedger::default()
            });
        let (state, quota) = self.state_of(&hop, task, &ledger, local_up, now).await;
        let step = spec_text(spec);
        let skipped = self
            .skips
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&(task, step.clone()))
            .cloned();
        StepStatus {
            state,
            quota,
            last_ok: ledger.last_ok,
            last_error: ledger.last_error.map(|(at, outcome)| StepError {
                at,
                words: outcome_words(hop.provider, &outcome),
            }),
            calls_24h: ledger.calls,
            failures_24h: ledger.failures,
            latency_ms: ledger.latency_ms,
            dry_days: ledger.dry_days,
            skipped,
            score: None,
            step,
        }
    }

    async fn state_of(
        &self,
        hop: &Hop,
        task: Purpose,
        ledger: &StepLedger,
        local_up: bool,
        now: DateTime<Utc>,
    ) -> (StepState, Option<Quota>) {
        if hop.provider == Provider::Glm {
            let state = if self.local_off() {
                StepState::Off
            } else if local_up {
                StepState::Ready
            } else {
                StepState::Down {
                    why: "not running".to_owned(),
                }
            };
            return (state, None);
        }
        if hop.slots.is_empty() {
            return (StepState::NoKey, None);
        }
        let lines = self.cap_lines(hop, task).await;
        let resets = |window: CapWindow| match window {
            CapWindow::Day => Some(day::next_reset(now)),
            CapWindow::Hour => None,
        };
        let quota = lines
            .iter()
            .max_by(|a, b| {
                let share = |line: &super::CapLine, other: &super::CapLine| {
                    u128::from(line.used) * u128::from(other.limit.max(1))
                };
                share(a, b).cmp(&share(b, a))
            })
            .map(|line| Quota {
                used: line.used,
                limit: u64::from(line.limit),
                window: line.window,
                resets_at: resets(line.window),
            });
        if let Some(full) = lines.iter().find(|line| line.used >= u64::from(line.limit)) {
            return (
                StepState::Capped {
                    window: full.window,
                    resets_at: resets(full.window),
                },
                quota,
            );
        }
        if matches!(hop.provider, Provider::Relay | Provider::Comma) {
            let down = ledger.last_error.as_ref().filter(|(at, outcome)| {
                outcome == "down"
                    && now - *at < DOWN_FOR
                    && ledger.last_ok.is_none_or(|ok| ok < *at)
            });
            if down.is_some() {
                return (
                    StepState::Down {
                        why: if hop.provider == Provider::Comma {
                            "the jobs API is not running".to_owned()
                        } else {
                            "Relay is not running".to_owned()
                        },
                    },
                    quota,
                );
            }
            let paced = hop.model.starts_with("gemini-web");
            return (
                if paced {
                    StepState::Paced
                } else {
                    StepState::Ready
                },
                quota,
            );
        }
        let (state, by_keys) = self.keyed_state(hop, now).await;
        (state, quota.or(by_keys))
    }

    /// The state of a hop with keys: refused, out for the day, resting, or ready; and its day's
    /// quota over every key.
    async fn keyed_state(&self, hop: &Hop, now: DateTime<Utc>) -> (StepState, Option<Quota>) {
        let mut refused = 0;
        let mut soonest: Option<TimeDelta> = None;
        let mut day_full = 0;
        let mut used_today = 0;
        for slot in &hop.slots {
            let window = self
                .store
                .provider_window(
                    hop.provider.as_str().to_owned(),
                    hop.model.clone(),
                    slot.key.clone(),
                    day::day_start(now),
                )
                .await
                .unwrap_or_default();
            used_today += u64::try_from(window.requests_day).unwrap_or(0);
            if hop.limit.rpd > 0 && window.requests_day >= i64::from(hop.limit.rpd) {
                day_full += 1;
            }
            let Some(resting) = self.book().wait(&slot.key, &hop.model, now) else {
                refused += 1;
                continue;
            };
            let wait = resting.max(room_in(hop.limit, window, 1_000, now).unwrap_or_default());
            soonest = Some(soonest.map_or(wait, |was| was.min(wait)));
        }
        let keys = hop.slots.len();
        let quota = (hop.limit.rpd > 0).then(|| Quota {
            used: used_today,
            limit: u64::from(hop.limit.rpd) * u64::try_from(keys).unwrap_or(1),
            window: CapWindow::Day,
            resets_at: Some(day::next_reset(now)),
        });
        let state = if refused == keys {
            StepState::KeyRefused
        } else if day_full == keys {
            StepState::QuotaOut {
                resets_at: day::next_reset(now),
            }
        } else {
            match soonest {
                Some(wait) if wait > TimeDelta::zero() => StepState::Cooling { until: now + wait },
                _ => StepState::Ready,
            }
        };
        (state, quota)
    }
}
