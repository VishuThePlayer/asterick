//! The writer and reviser calls and their JSON shapes.

use serde::{Deserialize, Serialize};

use crate::model::{self, CompleteError, Message, ModelClient};

const WRITER: &str = include_str!("../../prompts/writer.md");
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
/// (rules and examples); either may be empty.
pub async fn write(
    model: &dyn ModelClient,
    material: &str,
    playbook: &str,
    learned: &str,
    feedback: &str,
) -> Result<Written, WriteError> {
    let mut system = writer_prompt();
    system.push_str(playbook);
    if !learned.is_empty() {
        system.push_str("\n\n## What he has taught you\n");
        system.push_str(learned);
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
) -> Result<Version, WriteError> {
    let draft = serde_json::to_string(version)?;
    let messages = [
        Message::System {
            content: REVISER.to_owned(),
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

fn writer_prompt() -> String {
    with_gif_list(WRITER).replace("{{PROFILE}}", PROFILE.trim_end())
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
pub(super) async fn complete_json<T: serde::de::DeserializeOwned>(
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
        let prompt = writer_prompt();
        assert!(!prompt.contains("{{GIFS}}"));
        assert!(prompt.contains("\"surprised pikachu\": a consequence everyone saw coming"));
        assert!(known_gif("Surprised Pikachu"));
        assert!(!known_gif("kirk shrug movie quote"));
    }
}
