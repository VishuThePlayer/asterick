//! The `[providers]` and `[routing]` tables of `asterick.toml`, and the checks that keep a
//! private task off the cloud. Keys are never in the file: it names the environment variable.

use std::collections::HashMap;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::model::Purpose;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    /// The local model through llama.cpp: free, unlimited, and the only one that sees private work.
    Glm,
    Gemini,
    Groq,
}

impl Provider {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Glm => "glm",
            Self::Gemini => "gemini",
            Self::Groq => "groq",
        }
    }

    #[must_use]
    pub fn is_cloud(self) -> bool {
        self != Self::Glm
    }
}

/// One step of a route: `glm`, or `gemini:<model>`, or `groq:<model>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HopSpec {
    pub provider: Provider,
    /// Empty for the local model, whose name is in `[model]`.
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RoutingError {
    #[error("{0:?} is not a provider step; write glm, gemini:<model> or groq:<model>")]
    BadStep(String),
    #[error("{task:?} work is private, so its route may only be [\"glm\"], not {step:?}")]
    PrivateOnCloud { task: Purpose, step: String },
    #[error("{task:?} needs a Gemini model, not {step:?}")]
    GeminiOnly { task: Purpose, step: String },
    #[error("the route for {0:?} is empty")]
    Empty(Purpose),
}

impl FromStr for HopSpec {
    type Err = RoutingError;

    fn from_str(step: &str) -> Result<Self, Self::Err> {
        let bad = || RoutingError::BadStep(step.to_owned());
        match step.split_once(':') {
            None if step == "glm" => Ok(Self {
                provider: Provider::Glm,
                model: String::new(),
            }),
            Some((name, model)) if !model.is_empty() => {
                let provider = match name {
                    "gemini" => Provider::Gemini,
                    "groq" => Provider::Groq,
                    _ => return Err(bad()),
                };
                Ok(Self {
                    provider,
                    model: model.to_owned(),
                })
            }
            _ => Err(bad()),
        }
    }
}

/// What we hold ourselves to for one model. The providers' real limits are per project and shown
/// only behind a sign-in, so these are ours: set them below what the provider allows. 0 is no limit.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Limit {
    pub rpm: u32,
    pub tpm: u32,
    pub rpd: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CloudConfig {
    /// The environment variable that holds the API key.
    pub key_env: String,
    pub base_url: String,
    /// How long a call may take before the next provider is tried.
    pub timeout_seconds: u64,
    /// Per model.
    pub limits: HashMap<String, Limit>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ProvidersConfig {
    pub gemini: CloudConfig,
    pub groq: CloudConfig,
    pub privacy: PrivacyConfig,
}

/// Named exceptions to the privacy rule. Each is off unless the file turns it on.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PrivacyConfig {
    /// Lets job-application data (resume, profile, form answers and screenshots) go to Gemini and
    /// Groq. Chats, notes, learning and the never-mention list stay on the local model.
    pub job_data_to_cloud: bool,
}

fn limits(rows: &[(&str, u32, u32, u32)]) -> HashMap<String, Limit> {
    rows.iter()
        .map(|&(model, rpm, tpm, rpd)| (model.to_owned(), Limit { rpm, tpm, rpd }))
        .collect()
}

impl Default for ProvidersConfig {
    fn default() -> Self {
        Self {
            gemini: CloudConfig {
                key_env: "GEMINI_API_KEY".into(),
                base_url: "https://generativelanguage.googleapis.com/v1beta".into(),
                timeout_seconds: 60,
                limits: limits(&[
                    ("gemini-3.5-flash", 10, 200_000, 200),
                    ("gemini-3.5-flash-lite", 15, 200_000, 500),
                    ("gemini-3.1-flash-lite", 15, 200_000, 500),
                    ("gemini-embedding-2", 20, 100_000, 1000),
                ]),
            },
            privacy: PrivacyConfig::default(),
            groq: CloudConfig {
                key_env: "GROQ_API_KEY".into(),
                base_url: "https://api.groq.com/openai/v1".into(),
                timeout_seconds: 30,
                limits: limits(&[
                    ("openai/gpt-oss-120b", 20, 6_000, 500),
                    ("qwen/qwen3.8-27b", 20, 6_000, 500),
                    ("openai/gpt-oss-20b", 20, 6_000, 500),
                ]),
            },
        }
    }
}

impl Default for CloudConfig {
    fn default() -> Self {
        Self {
            key_env: String::new(),
            base_url: String::new(),
            timeout_seconds: 60,
            limits: HashMap::new(),
        }
    }
}

impl ProvidersConfig {
    #[must_use]
    pub fn cloud(&self, provider: Provider) -> Option<&CloudConfig> {
        match provider {
            Provider::Glm => None,
            Provider::Gemini => Some(&self.gemini),
            Provider::Groq => Some(&self.groq),
        }
    }
}

/// `[routing]`: for each kind of work, the providers to try in order. A kind left out keeps its
/// default.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(transparent)]
pub struct RoutingConfig(HashMap<Purpose, Vec<String>>);

const REPLY_ROUTE: [&str; 3] = ["glm", "gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"];
/// Public posts only, so the cloud goes first: it reads better than the local model and the work
/// is a few calls a day.
const STUDY_ROUTE: [&str; 4] = [
    "gemini:gemini-3.5-flash",
    "gemini:gemini-3.5-flash-lite",
    "glm",
    "groq:openai/gpt-oss-120b",
];

impl RoutingConfig {
    fn default_route(task: Purpose) -> Vec<String> {
        let route: &[&str] = match task {
            Purpose::Reply | Purpose::Quote => &REPLY_ROUTE,
            Purpose::Study => &STUDY_ROUTE,
            Purpose::Vision => &[
                "gemini:gemini-3.5-flash-lite",
                "gemini:gemini-3.5-flash",
                "gemini:gemini-3.1-flash-lite",
            ],
            Purpose::Embed => &["gemini:gemini-embedding-2"],
            Purpose::Scene => &["gemini:gemini-3.5-flash", "glm", "groq:openai/gpt-oss-120b"],
            Purpose::Chat
            | Purpose::Post
            | Purpose::Learn
            | Purpose::JobRead
            | Purpose::JobPrivate
            | Purpose::Other => &["glm"],
        };
        route.iter().map(|&step| step.to_owned()).collect()
    }

    /// Every task's route, checked: private work stays on `glm`, and a picture or a vector can
    /// only come from Gemini.
    pub fn resolve(&self) -> Result<HashMap<Purpose, Vec<HopSpec>>, RoutingError> {
        self.resolve_with(false)
    }

    /// The same, where job-application data may (or may not) go to the cloud.
    pub fn resolve_with(
        &self,
        job_data_to_cloud: bool,
    ) -> Result<HashMap<Purpose, Vec<HopSpec>>, RoutingError> {
        Purpose::ALL
            .into_iter()
            .map(|task| {
                let steps = self
                    .0
                    .get(&task)
                    .cloned()
                    .unwrap_or_else(|| Self::default_route(task));
                if steps.is_empty() {
                    return Err(RoutingError::Empty(task));
                }
                let route = steps
                    .iter()
                    .map(|step| {
                        let hop: HopSpec = step.parse()?;
                        if hop.provider.is_cloud() && !task.may_leave(job_data_to_cloud) {
                            return Err(RoutingError::PrivateOnCloud {
                                task,
                                step: step.clone(),
                            });
                        }
                        let sees = matches!(task, Purpose::Vision | Purpose::Embed);
                        if sees && hop.provider != Provider::Gemini {
                            return Err(RoutingError::GeminiOnly {
                                task,
                                step: step.clone(),
                            });
                        }
                        Ok(hop)
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                Ok((task, route))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn routing(toml_like: &[(Purpose, &[&str])]) -> RoutingConfig {
        RoutingConfig(
            toml_like
                .iter()
                .map(|(task, steps)| (*task, steps.iter().map(|&s| s.to_owned()).collect()))
                .collect(),
        )
    }

    #[test]
    fn steps_name_a_provider_and_a_model() {
        let hop: HopSpec = "gemini:gemini-3.5-flash".parse().unwrap();
        assert_eq!(hop.provider, Provider::Gemini);
        assert_eq!(hop.model, "gemini-3.5-flash");
        let groq: HopSpec = "groq:openai/gpt-oss-120b".parse().unwrap();
        assert_eq!(groq.model, "openai/gpt-oss-120b");
        assert_eq!("glm".parse::<HopSpec>().unwrap().provider, Provider::Glm);
        for bad in ["gemini", "gemini:", "openai:gpt", "glm:x", ""] {
            assert!(bad.parse::<HopSpec>().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_default_routes_keep_private_work_local_and_put_gemini_before_groq() {
        let routes = RoutingConfig::default().resolve().unwrap();
        for task in [
            Purpose::Chat,
            Purpose::Post,
            Purpose::Learn,
            Purpose::JobPrivate,
            Purpose::Other,
        ] {
            assert!(
                routes[&task]
                    .iter()
                    .all(|hop| hop.provider == Provider::Glm)
            );
        }
        let reply: Vec<_> = routes[&Purpose::Reply]
            .iter()
            .map(|hop| hop.provider)
            .collect();
        assert_eq!(reply, [Provider::Glm, Provider::Gemini, Provider::Groq]);
        let mut study: Vec<_> = routes[&Purpose::Study]
            .iter()
            .map(|hop| hop.provider)
            .collect();
        // Gemini first, in two models, then the local model, then Groq.
        study.dedup();
        assert_eq!(study, [Provider::Gemini, Provider::Glm, Provider::Groq]);
        assert_eq!(routes[&Purpose::Vision].len(), 3);
    }

    #[test]
    fn a_config_that_sends_private_work_to_the_cloud_is_refused() {
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn] {
            let config = routing(&[(task, &["glm", "gemini:gemini-3.5-flash"])]);
            assert!(
                matches!(config.resolve(), Err(RoutingError::PrivateOnCloud { .. })),
                "{task:?}"
            );
        }
        let allowed = routing(&[(Purpose::Reply, &["gemini:gemini-3.5-flash", "glm"])]);
        assert!(allowed.resolve().is_ok());
        // Study reads public posts; a route of only the local model needs no key at all.
        assert!(routing(&[(Purpose::Study, &["glm"])]).resolve().is_ok());
    }

    #[test]
    fn job_data_may_be_routed_to_the_cloud_only_with_the_exception() {
        let config = routing(&[(Purpose::JobPrivate, &["glm", "groq:openai/gpt-oss-120b"])]);
        assert!(matches!(
            config.resolve(),
            Err(RoutingError::PrivateOnCloud { .. })
        ));
        assert!(config.resolve_with(true).is_ok());
        let chat = routing(&[(Purpose::Chat, &["gemini:gemini-3.5-flash"])]);
        assert!(chat.resolve_with(true).is_err());
    }

    #[test]
    fn pictures_and_vectors_need_gemini() {
        assert!(matches!(
            routing(&[(Purpose::Vision, &["groq:openai/gpt-oss-120b"])]).resolve(),
            Err(RoutingError::GeminiOnly { .. })
        ));
        assert!(matches!(
            routing(&[(Purpose::Embed, &["glm"])]).resolve(),
            Err(RoutingError::GeminiOnly { .. })
        ));
        assert!(matches!(
            routing(&[(Purpose::Reply, &[])]).resolve(),
            Err(RoutingError::Empty(Purpose::Reply))
        ));
    }
}
