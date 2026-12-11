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
    /// `OpenRouter`'s free models, through its OpenAI-compatible API.
    OpenRouter,
    /// Relay on this machine, which now fronts Claude only (`relay:claude:<haiku|sonnet|opus>`).
    /// Treated as cloud.
    Relay,
}

impl Provider {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Glm => "glm",
            Self::Gemini => "gemini",
            Self::Groq => "groq",
            Self::OpenRouter => "openrouter",
            Self::Relay => "relay",
        }
    }

    #[must_use]
    pub fn is_cloud(self) -> bool {
        self != Self::Glm
    }
}

/// One step of a route: `glm`, or `gemini:<model>`, `groq:<model>`, `openrouter:<model>` or
/// `relay:claude:<haiku|sonnet|opus>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HopSpec {
    pub provider: Provider,
    /// Empty for the local model, whose name is in `[model]`.
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RoutingError {
    #[error(
        "{0:?} is not a provider step; write glm, gemini:<model>, groq:<model>, openrouter:<model> or relay:<target>"
    )]
    BadStep(String),
    #[error("{task:?} work is private, so its route may only be [\"glm\"], not {step:?}")]
    PrivateOnCloud { task: Purpose, step: String },
    #[error("{task:?} needs a model that reads pictures or makes vectors, not {step:?}")]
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
                    "openrouter" => Provider::OpenRouter,
                    "relay" => Provider::Relay,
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
    /// The environment variables that hold API keys, one key each. Every key has the limits below
    /// to itself, so more keys are more quota.
    pub key_envs: Vec<String>,
    /// The old way of naming a single key; the same as a `key_envs` of one.
    pub key_env: String,
    pub base_url: String,
    /// How long a call may take before the next provider is tried.
    pub timeout_seconds: u64,
    /// Per model.
    pub limits: HashMap<String, Limit>,
}

impl CloudConfig {
    /// The variables to read keys from: `key_envs`, or the single `key_env` if that is all there is.
    #[must_use]
    pub fn envs(&self) -> Vec<String> {
        if self.key_envs.is_empty() && !self.key_env.is_empty() {
            vec![self.key_env.clone()]
        } else {
            self.key_envs.clone()
        }
    }
}

/// Relay, the local endpoint that holds the keys itself: no key here, only where it is and who
/// Asterick says it is.
#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RelayConfig {
    pub base_url: String,
    /// Sent as `x-caller`, which Relay counts its calls by.
    pub caller: String,
    /// Long enough for Claude, which Relay allows 180 seconds.
    pub timeout_seconds: u64,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:8799/v1".into(),
            caller: "asterick".into(),
            timeout_seconds: 200,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ProvidersConfig {
    pub gemini: CloudConfig,
    pub groq: CloudConfig,
    pub openrouter: CloudConfig,
    pub relay: RelayConfig,
    pub privacy: PrivacyConfig,
}

/// Named exceptions to the privacy rule. Each is off unless the file turns it on.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PrivacyConfig {
    /// Lets job-application data (resume, profile, form answers and screenshots) go to Gemini and
    /// Groq. Chats, notes, learning and the never-mention list stay on the local model.
    pub job_data_to_cloud: bool,
    /// Lets original posts (`post` work: the writer, the reviewer and the reviser, which read
    /// public news, his public posts and his voice profile) go to the cloud. What he taught the
    /// writer and the profile stay on the local model, and the never-mention list still applies.
    pub posts_to_cloud: bool,
    /// Lets `learn` work (reviewing his decisions on drafts into rules) go to the cloud. Chosen by
    /// the user on 2026-12-12. The never-mention list still keeps a request at home.
    pub learning_to_cloud: bool,
}

fn envs(names: &[&str]) -> Vec<String> {
    names.iter().map(|&name| name.to_owned()).collect()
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
                key_envs: envs(&["GEMINI_API_KEY", "GEMINI_API_KEY_2", "GEMINI_API_KEY_3"]),
                key_env: String::new(),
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
            relay: RelayConfig::default(),
            groq: CloudConfig {
                key_envs: envs(&["GROQ_API_KEY"]),
                key_env: String::new(),
                base_url: "https://api.groq.com/openai/v1".into(),
                timeout_seconds: 30,
                limits: limits(&[
                    ("openai/gpt-oss-120b", 20, 6_000, 500),
                    ("qwen/qwen3.8-27b", 20, 6_000, 500),
                    ("openai/gpt-oss-20b", 20, 6_000, 500),
                ]),
            },
            openrouter: CloudConfig {
                key_envs: envs(&["OPENROUTER_API_KEY"]),
                key_env: String::new(),
                base_url: "https://openrouter.ai/api/v1".into(),
                timeout_seconds: 60,
                limits: limits(&[
                    ("nvidia/nemotron-3-ultra-550b-a55b:free", 15, 0, 45),
                    ("nvidia/nemotron-3.5-super-vl:free", 15, 0, 45),
                ]),
            },
        }
    }
}

impl Default for CloudConfig {
    fn default() -> Self {
        Self {
            key_envs: Vec::new(),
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
            Provider::Glm | Provider::Relay => None,
            Provider::Gemini => Some(&self.gemini),
            Provider::Groq => Some(&self.groq),
            Provider::OpenRouter => Some(&self.openrouter),
        }
    }
}

/// `[routing]`: for each kind of work, the providers to try in order. A kind left out keeps its
/// default.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(transparent)]
pub struct RoutingConfig(HashMap<Purpose, Vec<String>>);

const NEMOTRON: &str = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free";
/// The free cloud models first, the local model last.
const REPLY_ROUTE: [&str; 4] = [
    "gemini:gemini-3.5-flash-lite",
    "groq:openai/gpt-oss-120b",
    NEMOTRON,
    "glm",
];
/// Public posts only, so the cloud goes first: it reads better than the local model and the work
/// is a few calls a day. Claude comes after the free models, since it shares the user's plan.
const STUDY_ROUTE: [&str; 4] = [
    "gemini:gemini-3.5-flash",
    NEMOTRON,
    "relay:claude:sonnet",
    "glm",
];

impl RoutingConfig {
    /// One kind of work with the given steps, the rest at their defaults.
    #[cfg(test)]
    pub(super) fn from_steps(task: Purpose, steps: &[&str]) -> Self {
        Self(HashMap::from([(
            task,
            steps.iter().map(|&s| s.to_owned()).collect(),
        )]))
    }

    fn default_route(task: Purpose) -> Vec<String> {
        let route: &[&str] = match task {
            Purpose::Reply | Purpose::Quote => &REPLY_ROUTE,
            Purpose::Study => &STUDY_ROUTE,
            Purpose::Vision => &[
                "gemini:gemini-3.5-flash-lite",
                "gemini:gemini-3.5-flash",
                "openrouter:nvidia/nemotron-3.5-super-vl:free",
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
        self.resolve_with(PrivacyConfig::default())
    }

    /// The same, where job-application data may (or may not) go to the cloud.
    pub fn resolve_with(
        &self,
        privacy: PrivacyConfig,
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
                        if hop.provider.is_cloud() && !task.may_leave(privacy) {
                            return Err(RoutingError::PrivateOnCloud {
                                task,
                                step: step.clone(),
                            });
                        }
                        let can_see = match task {
                            Purpose::Vision => {
                                !matches!(hop.provider, Provider::Glm | Provider::Groq)
                            }
                            Purpose::Embed => hop.provider == Provider::Gemini,
                            _ => true,
                        };
                        if !can_see {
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
    use serde_json::json;

    use super::*;

    #[test]
    fn one_key_env_is_the_same_as_a_list_of_one() {
        let old: CloudConfig = serde_json::from_value(json!({ "key_env": "OLD_KEY" })).unwrap();
        assert_eq!(old.envs(), ["OLD_KEY"]);
        let list: CloudConfig = serde_json::from_value(json!({ "key_envs": ["A", "B"] })).unwrap();
        assert_eq!(list.envs(), ["A", "B"]);
        assert_eq!(
            ProvidersConfig::default().gemini.envs(),
            ["GEMINI_API_KEY", "GEMINI_API_KEY_2", "GEMINI_API_KEY_3"]
        );
    }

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
        let free: HopSpec = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"
            .parse()
            .unwrap();
        assert_eq!(free.provider, Provider::OpenRouter);
        assert_eq!(free.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
        assert_eq!("glm".parse::<HopSpec>().unwrap().provider, Provider::Glm);
        for bad in [
            "gemini",
            "gemini:",
            "openai:gpt",
            "glm:x",
            "relay",
            "relay:",
            "",
        ] {
            assert!(bad.parse::<HopSpec>().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_relay_step_splits_at_the_first_colon_only() {
        let route: HopSpec = "relay:smart".parse().unwrap();
        assert_eq!(
            (route.provider, route.model.as_str()),
            (Provider::Relay, "smart")
        );
        let target: HopSpec = "relay:claude:sonnet".parse().unwrap();
        assert_eq!(
            (target.provider, target.model.as_str()),
            (Provider::Relay, "claude:sonnet")
        );
    }

    #[test]
    fn relay_counts_as_cloud_so_private_work_may_not_name_it() {
        assert!(Provider::Relay.is_cloud());
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn] {
            let config = routing(&[(task, &["glm", "relay:smart"])]);
            assert!(
                matches!(config.resolve(), Err(RoutingError::PrivateOnCloud { .. })),
                "{task:?}"
            );
        }
        let ok = routing(&[
            (Purpose::Reply, &["relay:fast", "glm"]),
            (
                Purpose::Vision,
                &["relay:vision", "gemini:gemini-3.5-flash"],
            ),
        ]);
        assert!(ok.resolve().is_ok());
        assert!(
            routing(&[(Purpose::Embed, &["relay:fast"])])
                .resolve()
                .is_err()
        );
    }

    #[test]
    fn the_default_routes_keep_private_work_local_and_put_the_free_cloud_before_claude_and_glm() {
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
        assert_eq!(
            reply,
            [
                Provider::Gemini,
                Provider::Groq,
                Provider::OpenRouter,
                Provider::Glm
            ]
        );
        let mut study: Vec<_> = routes[&Purpose::Study]
            .iter()
            .map(|hop| hop.provider)
            .collect();
        // The free models, then Claude through Relay, then the local model.
        study.dedup();
        assert_eq!(
            study,
            [
                Provider::Gemini,
                Provider::OpenRouter,
                Provider::Relay,
                Provider::Glm
            ]
        );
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

    fn job_data() -> PrivacyConfig {
        PrivacyConfig {
            job_data_to_cloud: true,
            ..PrivacyConfig::default()
        }
    }

    #[test]
    fn original_posts_may_be_routed_to_the_cloud_only_with_their_exception() {
        let config = routing(&[(Purpose::Post, &["relay:smart", "glm"])]);
        assert!(matches!(
            config.resolve(),
            Err(RoutingError::PrivateOnCloud { .. })
        ));
        let posts = PrivacyConfig {
            posts_to_cloud: true,
            ..PrivacyConfig::default()
        };
        assert!(config.resolve_with(posts).is_ok());
        // The exception is for posts only.
        for task in [Purpose::Chat, Purpose::Learn] {
            let other = routing(&[(task, &["relay:smart"])]);
            assert!(other.resolve_with(posts).is_err(), "{task:?}");
        }
    }

    #[test]
    fn job_data_may_be_routed_to_the_cloud_only_with_the_exception() {
        let config = routing(&[(Purpose::JobPrivate, &["glm", "groq:openai/gpt-oss-120b"])]);
        assert!(matches!(
            config.resolve(),
            Err(RoutingError::PrivateOnCloud { .. })
        ));
        assert!(config.resolve_with(job_data()).is_ok());
        let chat = routing(&[(Purpose::Chat, &["gemini:gemini-3.5-flash"])]);
        assert!(chat.resolve_with(job_data()).is_err());
    }

    #[test]
    fn pictures_and_vectors_need_a_model_that_has_them() {
        assert!(
            routing(&[(
                Purpose::Vision,
                &["openrouter:nvidia/nemotron-3.5-super-vl:free"]
            )])
            .resolve()
            .is_ok()
        );
        assert!(
            routing(&[(Purpose::Embed, &["openrouter:x"])])
                .resolve()
                .is_err()
        );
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
