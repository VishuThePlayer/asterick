//! A second look at media once a draft has won: is there a reaction GIF that makes it land?

use serde::Deserialize;

use super::write::{Media, MediaKind, WriteError, complete_json, known_gif, with_gif_list};
use crate::model::{Message, ModelClient};

const MEDIA: &str = include_str!("../../prompts/media.md");
const MEDIA_TOKENS: u32 = 200;
/// The editor must rate the fit at least this high; anything less goes out as plain text.
const FIT_GATE: u8 = 8;

#[derive(Deserialize)]
struct Choice {
    gif: String,
    fit: u8,
    #[serde(default)]
    why: String,
}

/// Picks a curated reaction GIF for `post`, or `None` when nothing is a banger.
pub async fn choose_gif(model: &dyn ModelClient, post: &str) -> Result<Option<Media>, WriteError> {
    let messages = [
        Message::System {
            content: with_gif_list(MEDIA),
        },
        Message::User {
            content: format!("POST\n{post}"),
        },
    ];
    let choice: Choice = complete_json(model, &messages, MEDIA_TOKENS).await?;
    Ok(accept(choice))
}

fn accept(choice: Choice) -> Option<Media> {
    (choice.fit >= FIT_GATE && choice.fit <= 10 && known_gif(&choice.gif)).then(|| Media {
        kind: MediaKind::Gif,
        query: choice.gif.trim().to_lowercase(),
        why: choice.why,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choice(gif: &str, fit: u8) -> Choice {
        Choice {
            gif: gif.into(),
            fit,
            why: String::new(),
        }
    }

    #[test]
    fn only_strong_fits_from_the_list_survive() {
        assert!(accept(choice("Surprised Pikachu", 9)).is_some());
        assert!(accept(choice("surprised pikachu", 7)).is_none());
        assert!(accept(choice("none", 10)).is_none());
        assert!(accept(choice("dancing baby", 10)).is_none());
    }
}
