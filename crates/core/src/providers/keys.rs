//! The API keys a provider may have several of, which one to use next, and when to leave one
//! alone. A key is known by the name of its environment variable; its value is never printed,
//! logged or stored.

use std::collections::HashMap;

use chrono::{DateTime, NaiveTime, TimeDelta, Utc};

use super::config::{CloudConfig, Provider, ProvidersConfig};
use super::day;
use crate::model::ModelError;

/// After a plain 429.
const RATE_COOLDOWN: TimeDelta = TimeDelta::seconds(60);

/// One API key. It has no `Debug`, so it cannot end up in a log by accident.
#[derive(Clone)]
pub struct Key {
    /// The environment variable it came from.
    pub env: String,
    pub value: String,
}

/// The keys that are set, per provider, in the order the config lists them. A provider without
/// one is skipped on every route.
#[derive(Clone, Default)]
pub struct Keys {
    pub gemini: Vec<Key>,
    pub groq: Vec<Key>,
    pub openrouter: Vec<Key>,
}

impl Keys {
    /// Reads every variable `[providers]` names, from this process's environment or, on Windows,
    /// from the saved user environment, so a key added after the terminal opened works after a
    /// restart.
    #[must_use]
    pub fn read(config: &ProvidersConfig) -> Self {
        let read = |provider| {
            let names = config
                .cloud(provider)
                .map(CloudConfig::envs)
                .unwrap_or_default();
            read_all(&names, read_key)
        };
        Self {
            gemini: read(Provider::Gemini),
            groq: read(Provider::Groq),
            openrouter: read(Provider::OpenRouter),
        }
    }

    #[must_use]
    pub fn of(&self, provider: Provider) -> &[Key] {
        match provider {
            Provider::Gemini => &self.gemini,
            Provider::Groq => &self.groq,
            Provider::OpenRouter => &self.openrouter,
            Provider::Glm | Provider::Relay | Provider::Comma => &[],
        }
    }
}

/// The names that have a non-empty value.
fn read_all(names: &[String], lookup: impl Fn(&str) -> Option<String>) -> Vec<Key> {
    names
        .iter()
        .filter_map(|name| {
            let value = lookup(name)?;
            (!value.trim().is_empty()).then(|| Key {
                env: name.clone(),
                value: value.trim().to_owned(),
            })
        })
        .collect()
}

/// One variable, from this process's environment or the saved user environment.
#[must_use]
pub fn read_key(name: &str) -> Option<String> {
    std::env::var(name).ok().or_else(|| saved_user_env(name))
}

#[cfg(windows)]
fn saved_user_env(name: &str) -> Option<String> {
    let out = std::process::Command::new("reg")
        .args(["query", r"HKCU\Environment", "/v", name])
        .output()
        .ok()?;
    // A match reads: "    NAME    REG_SZ    value".
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            if parts.next()? != name {
                return None;
            }
            parts.nth(1).map(str::to_owned)
        })
}

#[cfg(not(windows))]
fn saved_user_env(_name: &str) -> Option<String> {
    None
}

/// Why a key is being left alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hold {
    /// For this model, until then.
    Until(DateTime<Utc>),
    /// For every model, until the program restarts: the provider refused the key itself.
    Session(u16),
}

/// What a refusal says about the key that made the request, if anything: a 429 is a minute, a 402
/// or a daily-quota 429 is the rest of the provider's day, a 401 or 403 is the session.
#[must_use]
pub fn hold_for(error: &ModelError, provider: Provider, now: DateTime<Utc>) -> Option<Hold> {
    let ModelError::Status { status, body } = error else {
        return None;
    };
    let body = body.to_lowercase();
    let daily = body.contains("perday") || body.contains("per day") || body.contains("daily");
    match status {
        402 => Some(Hold::Until(day_ends(provider, now))),
        429 if daily => Some(Hold::Until(day_ends(provider, now))),
        429 => Some(Hold::Until(now + RATE_COOLDOWN)),
        401 | 403 => Some(Hold::Session(*status)),
        _ => None,
    }
}

/// When the provider's daily quota resets: Gemini at midnight US Pacific, the others at UTC.
fn day_ends(provider: Provider, now: DateTime<Utc>) -> DateTime<Utc> {
    if provider == Provider::Gemini {
        return day::next_reset(now);
    }
    now.date_naive().and_time(NaiveTime::MIN).and_utc() + TimeDelta::days(1)
}

/// Which keys are being left alone, and which was used least recently.
#[derive(Default)]
pub struct KeyBook {
    cooling: HashMap<(String, String), DateTime<Utc>>,
    refused: HashMap<String, u16>,
    /// A counter that grows with each use, so "least recently used" needs no clock.
    used: HashMap<String, u64>,
    tick: u64,
}

impl KeyBook {
    /// Whether `key` may take a request for `model` now.
    #[cfg(test)]
    #[must_use]
    pub fn is_ready(&self, key: &str, model: &str, now: DateTime<Utc>) -> bool {
        self.wait(key, model, now) == Some(TimeDelta::zero())
    }

    /// How long until `key` may take a request for `model`: zero when it may now, `None` when the
    /// provider refused the key for the session.
    #[must_use]
    pub fn wait(&self, key: &str, model: &str, now: DateTime<Utc>) -> Option<TimeDelta> {
        if self.refused.contains_key(key) {
            return None;
        }
        let until = self.cooling.get(&(key.to_owned(), model.to_owned()));
        Some(until.map_or(TimeDelta::zero(), |until| (*until - now).max(TimeDelta::zero())))
    }

    /// Smaller is less recently used; a key never used is 0.
    #[must_use]
    pub fn rank(&self, key: &str) -> u64 {
        self.used.get(key).copied().unwrap_or(0)
    }

    pub fn used(&mut self, key: &str) {
        self.tick += 1;
        self.used.insert(key.to_owned(), self.tick);
    }

    pub fn hold(&mut self, key: &str, model: &str, hold: Hold) {
        match hold {
            Hold::Until(until) => {
                self.cooling
                    .insert((key.to_owned(), model.to_owned()), until);
            }
            Hold::Session(status) => {
                self.refused.insert(key.to_owned(), status);
            }
        }
    }

    /// The models `key` is cooling for beyond `now`, and the status that refused it, if any.
    #[must_use]
    pub fn status(
        &self,
        key: &str,
        now: DateTime<Utc>,
    ) -> (Vec<(String, DateTime<Utc>)>, Option<u16>) {
        let mut cooling: Vec<_> = self
            .cooling
            .iter()
            .filter(|((name, _), until)| name == key && **until > now)
            .map(|((_, model), until)| (model.clone(), *until))
            .collect();
        cooling.sort();
        (cooling, self.refused.get(key).copied())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(status: u16, body: &str) -> ModelError {
        ModelError::Status {
            status,
            body: body.to_owned(),
        }
    }

    fn now() -> DateTime<Utc> {
        "2026-12-12T20:00:00Z".parse().unwrap()
    }

    #[test]
    fn keys_are_read_from_a_list_and_empty_or_missing_ones_are_left_out() {
        let names: Vec<String> = ["A", "B", "C", "D"].map(String::from).to_vec();
        let lookup = |name: &str| match name {
            "A" => Some("one".to_owned()),
            "B" => Some("  ".to_owned()),
            "D" => Some(" four \n".to_owned()),
            _ => None,
        };
        let keys = read_all(&names, lookup);
        let seen: Vec<_> = keys
            .iter()
            .map(|k| (k.env.as_str(), k.value.as_str()))
            .collect();
        assert_eq!(seen, [("A", "one"), ("D", "four")]);
    }

    #[test]
    fn keys_take_turns_least_recently_used_first() {
        let mut book = KeyBook::default();
        let mut seen = Vec::new();
        for _ in 0..6 {
            let key = ["K1", "K2", "K3"]
                .into_iter()
                .min_by_key(|key| book.rank(key))
                .unwrap();
            book.used(key);
            seen.push(key);
        }
        assert_eq!(seen, ["K1", "K2", "K3", "K1", "K2", "K3"]);
    }

    #[test]
    fn a_429_holds_the_key_for_that_model_for_a_minute() {
        let mut book = KeyBook::default();
        let hold = hold_for(&status(429, "slow down"), Provider::Gemini, now()).unwrap();
        assert_eq!(hold, Hold::Until(now() + TimeDelta::seconds(60)));
        book.hold("K1", "flash", hold);
        assert!(!book.is_ready("K1", "flash", now()));
        assert!(book.is_ready("K1", "lite", now()));
        assert!(book.is_ready("K2", "flash", now()));
        assert!(book.is_ready("K1", "flash", now() + TimeDelta::seconds(60)));
    }

    #[test]
    fn a_402_or_a_daily_quota_holds_until_the_providers_day_ends() {
        let quota = status(
            429,
            "Quota exceeded: GenerateRequestsPerDayPerProjectPerModel",
        );
        // Gemini's day ends at midnight Pacific, 08:00 UTC in winter.
        let reset: DateTime<Utc> = "2026-12-13T08:00:00Z".parse().unwrap();
        assert_eq!(
            hold_for(&quota, Provider::Gemini, now()),
            Some(Hold::Until(reset))
        );
        assert_eq!(
            hold_for(&status(402, ""), Provider::Gemini, now()),
            Some(Hold::Until(reset))
        );
        // The others reset at UTC midnight.
        let utc: DateTime<Utc> = "2026-12-13T00:00:00Z".parse().unwrap();
        assert_eq!(
            hold_for(&status(402, ""), Provider::Groq, now()),
            Some(Hold::Until(utc))
        );
    }

    #[test]
    fn a_refused_key_is_out_for_every_model_and_a_server_error_says_nothing_about_it() {
        let mut book = KeyBook::default();
        let hold = hold_for(&status(401, "bad key"), Provider::Groq, now()).unwrap();
        assert_eq!(hold, Hold::Session(401));
        book.hold("K1", "any", hold);
        assert!(!book.is_ready("K1", "other", now()));
        assert_eq!(book.status("K1", now()).1, Some(401));
        assert_eq!(hold_for(&status(500, ""), Provider::Groq, now()), None);
        assert_eq!(hold_for(&status(404, ""), Provider::Groq, now()), None);
    }
}
