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

/// Why nothing on a route can write now, for the cards whose work it does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Blocker {
    /// The blocker by name: "Relay is down", "All reply models are out of quota".
    pub why: String,
    /// When the first model on the route may take work again, where that is known.
    pub until: Option<DateTime<Utc>>,
}

/// What holds a step back, after its name.
fn held_words(state: &StepState) -> String {
    match state {
        StepState::Ready | StepState::Paced => "is ready".to_owned(),
        StepState::NoKey => "has no API key".to_owned(),
        StepState::KeyRefused => "has its key refused".to_owned(),
        StepState::Cooling { .. } => "is resting after a limit".to_owned(),
        StepState::Capped { .. } => "is at its cap".to_owned(),
        StepState::QuotaOut { .. } => "is out of quota".to_owned(),
        StepState::Down { why } => format!("is {why}"),
        StepState::Off => "is switched off".to_owned(),
    }
}

/// Why no step of a route can take work now, or `None` while any step can: the route's real
/// state, never the local model's alone (a route that is all cloud runs with the local model
/// off). `work` names the models in the sentence: "reply".
#[must_use]
pub fn blocker(steps: &[StepStatus], work: &str) -> Option<Blocker> {
    if steps.iter().any(|step| step.state.takes_work()) {
        return None;
    }
    let until = steps
        .iter()
        .filter_map(|step| match &step.state {
            StepState::QuotaOut { resets_at } => Some(*resets_at),
            StepState::Capped { resets_at, .. } => *resets_at,
            StepState::Cooling { until } => Some(*until),
            _ => None,
        })
        .min();
    let relay_down = |step: &&StepStatus| {
        step.step.starts_with("relay:") && matches!(step.state, StepState::Down { .. })
    };
    let spent = |step: &&StepStatus| {
        matches!(
            step.state,
            StepState::QuotaOut { .. } | StepState::Capped { .. }
        )
    };
    let relay = steps.iter().filter(relay_down).count();
    let rest: Vec<&StepStatus> = steps.iter().filter(|step| !relay_down(step)).collect();
    let rest_spent = !rest.is_empty() && rest.iter().all(spent);
    let why = if steps.is_empty() {
        format!("No {work} model is on the route")
    } else if relay > 0 && rest.is_empty() {
        "Relay is down".to_owned()
    } else if relay == 0 && rest_spent {
        format!("All {work} models are out of quota")
    } else if rest_spent {
        format!("Relay is down and the other {work} models are out of quota")
    } else {
        let mut parts: Vec<String> = Vec::new();
        if relay > 0 {
            parts.push("Relay is down".to_owned());
        }
        parts.extend(
            rest.iter()
                .map(|step| format!("{} {}", step.step, held_words(&step.state))),
        );
        format!("No {work} model can answer: {}", parts.join("; "))
    };
    Some(Blocker { why, until })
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
            // Gemini web and AI Studio are both paced by Comma.
            let paced = hop.model.starts_with("gemini-web")
                || super::hop_spec(hop).site() == Some(crate::providers::Site::AiStudio);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn step(name: &str, state: StepState) -> StepStatus {
        StepStatus {
            step: name.to_owned(),
            state,
            quota: None,
            last_ok: None,
            last_error: None,
            calls_24h: 0,
            failures_24h: 0,
            latency_ms: None,
            dry_days: 0,
            skipped: None,
            score: None,
        }
    }

    fn down() -> StepState {
        StepState::Down {
            why: "not running".to_owned(),
        }
    }

    const SONNET: &str = "relay:claude:sonnet";
    const FLASH: &str = "gemini:gemini-3.5-flash";
    const LITE: &str = "gemini:gemini-3.1-flash-lite";

    #[test]
    fn a_route_with_a_ready_cloud_step_is_not_blocked_by_the_local_model_being_off() {
        // The owner's replies on 2026-12-14: Relay writes, the Gemini API is spent, GLM is off.
        let at = Utc::now() + TimeDelta::hours(5);
        let route = [
            step(SONNET, StepState::Ready),
            step(FLASH, StepState::QuotaOut { resets_at: at }),
            step("glm", StepState::Off),
        ];
        assert_eq!(blocker(&route, "reply"), None);
        // Gemini web alone, paced by Comma, also writes.
        let paced = [step("glm", down()), step("comma:gemini-web:Neon", StepState::Paced)];
        assert_eq!(blocker(&paced, "reply"), None);
    }

    #[test]
    fn the_blocker_is_named_relay_down_or_out_of_quota_until_when() {
        let soon = Utc::now() + TimeDelta::hours(2);
        let later = Utc::now() + TimeDelta::hours(9);
        let relay = blocker(&[step(SONNET, down()), step("relay:claude:opus", down())], "reply");
        assert_eq!(
            relay,
            Some(Blocker {
                why: "Relay is down".to_owned(),
                until: None
            })
        );
        let spent = [
            step(FLASH, StepState::QuotaOut { resets_at: later }),
            step(LITE, StepState::QuotaOut { resets_at: soon }),
        ];
        assert_eq!(
            blocker(&spent, "reply"),
            Some(Blocker {
                why: "All reply models are out of quota".to_owned(),
                until: Some(soon)
            }),
            "until the first one is back"
        );
        let both = [
            step(SONNET, down()),
            step(FLASH, StepState::QuotaOut { resets_at: later }),
        ];
        assert_eq!(
            blocker(&both, "reply"),
            Some(Blocker {
                why: "Relay is down and the other reply models are out of quota".to_owned(),
                until: Some(later)
            })
        );
        let mixed = [step(SONNET, down()), step(FLASH, StepState::NoKey), step("glm", StepState::Off)];
        assert_eq!(
            blocker(&mixed, "reply").map(|blocker| blocker.why).as_deref(),
            Some("No reply model can answer: Relay is down; gemini:gemini-3.5-flash has no API key; glm is switched off")
        );
        assert_eq!(
            blocker(&[], "post").map(|blocker| blocker.why).as_deref(),
            Some("No post model is on the route")
        );
        // The local model alone and down is said as it is.
        assert_eq!(
            blocker(&[step("glm", down())], "reply").map(|blocker| blocker.why).as_deref(),
            Some("No reply model can answer: glm is not running")
        );
    }
}
