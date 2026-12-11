//! The writer and reviser calls and their JSON shapes.

use serde::{Deserialize, Serialize};

use super::guidance::Guidance;
use crate::model::{self, CompleteError, Message, ModelClient};
use crate::providers::guard;

const WRITER: &str = include_str!("../../prompts/writer.md");
/// The prompts as they were before his own posts were studied: the baseline of the offline test,
/// and what runs until the studied ones have won it.
const BASELINE_WRITER: &str = include_str!("../../prompts/baseline/writer.md");
const BASELINE_REVISER: &str = include_str!("../../prompts/baseline/revise.md");
/// Reaction GIFs the writer may pick, one `name<TAB>meaning` per line. The same list is the
/// allow-list in [`known_gif`], so the prompt and the check cannot drift apart.
const GIFS: &str = include_str!("../../prompts/gifs.tsv");
/// True facts about the user. The writer may build posts on them, and the checks accept their
/// numbers, so "my laptop GPU hits 90°C" is not mistaken for an invented figure.
pub const PROFILE: &str = include_str!("../../prompts/profile.md");
const REVISER: &str = include_str!("../../prompts/revise.md");
const WRITER_TOKENS: u32 = 2_600;
/// Local models occasionally emit malformed or overlong JSON; one fresh sample usually fixes it.
const ATTEMPTS: u32 = 2;
const REVISER_TOKENS: u32 = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    None,
    Gif,
    Image,
    Video,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Media {
    pub kind: MediaKind,
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub why: String,
}

impl Media {
    pub const NONE: Self = Self {
        kind: MediaKind::None,
        query: String::new(),
        why: String::new(),
    };
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Version {
    #[serde(default)]
    pub format: String,
    pub text: String,
    #[serde(default)]
    pub specifics: Vec<String>,
    #[serde(default = "no_media")]
    pub media: Media,
}

fn no_media() -> Media {
    Media::NONE
}

#[derive(Debug)]
pub enum Written {
    Versions {
        angle: String,
        versions: Vec<Version>,
    },
    Skipped(String),
}

#[derive(Deserialize)]
struct WriterReply {
    skip: Option<String>,
    #[serde(default)]
    angle: String,
    #[serde(default)]
    posts: Vec<Version>,
}

#[derive(Debug, thiserror::Error)]
pub enum WriteError {
    #[error(transparent)]
    Model(#[from] CompleteError),
    #[error("the model did not return a JSON object")]
    NoJson,
    #[error("the model's JSON has the wrong shape: {0}")]
    Shape(#[from] serde_json::Error),
}

/// `feedback` is empty on the first round and explains the previous round's failures after.
/// `playbook` is the skills the writer follows, and `learned` what the user's decisions taught
/// (rules and examples); either may be empty. `guidance` is his voice and his best posts.
pub async fn write(
    model: &dyn ModelClient,
    material: &str,
    playbook: &str,
    learned: &str,
    feedback: &str,
    guidance: &Guidance,
) -> Result<Written, WriteError> {
    write_for(model, material, playbook, learned, feedback, guidance, true).await
}

/// The writer as a cloud provider sees it: no profile and nothing he has taught it. For comparing
/// providers on the same prompt, since the cloud never gets the profile.
pub async fn write_public(
    model: &dyn ModelClient,
    material: &str,
    playbook: &str,
) -> Result<Written, WriteError> {
    write_for(
        model,
        material,
        playbook,
        "",
        "",
        &Guidance::baseline(),
        false,
    )
    .await
}

async fn write_for(
    model: &dyn ModelClient,
    material: &str,
    playbook: &str,
    learned: &str,
    feedback: &str,
    guidance: &Guidance,
    with_profile: bool,
) -> Result<Written, WriteError> {
    let mut system = writer_prompt(guidance);
    if !with_profile {
        system = guard::without_private(&system);
    }
    system.push_str(playbook);
    if !learned.is_empty() {
        // What he has taught the writer comes from his own decisions: it stays on his machine.
        system.push_str("\n\n## What he has taught you\n");
        system.push_str(&guard::private(learned));
    }
    let messages = [
        Message::System { content: system },
        Message::User {
            content: if feedback.is_empty() {
                format!("SOURCE\n{material}")
            } else {
                format!("SOURCE\n{material}\n\nFEEDBACK\n{feedback}")
            },
        },
    ];
    let reply: WriterReply = complete_json(model, &messages, WRITER_TOKENS).await?;
    Ok(
        match reply.skip.filter(|reason| !reason.trim().is_empty()) {
            Some(reason) => Written::Skipped(reason),
            None => Written::Versions {
                angle: reply.angle,
                versions: reply.posts,
            },
        },
    )
}

pub async fn revise(
    model: &dyn ModelClient,
    material: &str,
    version: &Version,
    fix: &str,
    guidance: &Guidance,
) -> Result<Version, WriteError> {
    let draft = serde_json::to_string(version)?;
    let instructions = if guidance.studied {
        REVISER
    } else {
        BASELINE_REVISER
    };
    let messages = [
        Message::System {
            content: guidance.fill(instructions),
        },
        Message::User {
            content: format!("SOURCE\n{material}\n\nPOST\n{draft}\n\nEDITOR'S FIX\n{fix}"),
        },
    ];
    let mut revised: Version = complete_json(model, &messages, REVISER_TOKENS).await?;
    revised.format.clone_from(&version.format);
    Ok(revised)
}

fn gifs() -> impl Iterator<Item = (&'static str, &'static str)> {
    GIFS.lines().filter_map(|line| line.split_once('\t'))
}

/// The profile is marked private: the local model reads it, and a cloud provider asked to write
/// a quote in its place does not. His voice and his best posts are public, so they are not.
#[must_use]
pub fn writer_prompt(guidance: &Guidance) -> String {
    let base = if guidance.studied {
        WRITER
    } else {
        BASELINE_WRITER
    };
    guidance.fill(&with_gif_list(base).replace("{{PROFILE}}", &guard::private(PROFILE.trim_end())))
}

/// Fills the `{{GIFS}}` placeholder of a prompt with the curated list.
pub(super) fn with_gif_list(prompt: &str) -> String {
    let list: Vec<String> = gifs()
        .map(|(name, meaning)| ["  - \"", name, "\": ", meaning].concat())
        .collect();
    prompt.replace("{{GIFS}}", &list.join("\n"))
}

/// True when `query` names one of the curated reaction GIFs.
#[must_use]
pub fn known_gif(query: &str) -> bool {
    let query = query.trim().to_lowercase();
    gifs().any(|(name, _)| name == query)
}

/// Asks for JSON and parses it, sampling again once when the reply is malformed or cut off.
/// Transport errors are not retried: the server is down, not the sample bad.
pub async fn complete_json<T: serde::de::DeserializeOwned>(
    model: &dyn ModelClient,
    messages: &[Message],
    max_tokens: u32,
) -> Result<T, WriteError> {
    let mut attempt = 1;
    loop {
        let result = match model::complete(model, messages, max_tokens, true).await {
            Ok(reply) => parse(&reply),
            Err(CompleteError::Truncated(limit)) => {
                Err(WriteError::Model(CompleteError::Truncated(limit)))
            }
            Err(error) => return Err(error.into()),
        };
        match result {
            Err(error) if attempt < ATTEMPTS => {
                tracing::debug!(%error, attempt, "retrying malformed model reply");
                attempt += 1;
            }
            result => return result,
        }
    }
}

/// Models sometimes wrap JSON in prose or a code fence, so take the outermost object.
pub(super) fn parse<T: serde::de::DeserializeOwned>(reply: &str) -> Result<T, WriteError> {
    let json = reply
        .find('{')
        .zip(reply.rfind('}'))
        .and_then(|(start, end)| reply.get(start..=end))
        .ok_or(WriteError::NoJson)?;
    Ok(serde_json::from_str(json)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gif_list_reaches_the_prompt_and_the_check() {
        let prompt = writer_prompt(&Guidance::baseline());
        assert!(!prompt.contains("{{GIFS}}"));
        assert!(prompt.contains("\"surprised pikachu\": a consequence everyone saw coming"));
        assert!(known_gif("Surprised Pikachu"));
        assert!(!known_gif("kirk shrug movie quote"));
    }

    #[test]
    fn the_profile_is_for_the_local_model_only() {
        let prompt = writer_prompt(&Guidance::baseline());
        assert!(prompt.contains("Backend/full-stack TypeScript developer"));
        let cloud = guard::without_private(&prompt);
        assert!(!cloud.contains("Backend/full-stack TypeScript developer"));
        assert!(!cloud.contains("Chai aur Code"));
        assert!(cloud.contains("You ghost-write X posts"));
    }
}
