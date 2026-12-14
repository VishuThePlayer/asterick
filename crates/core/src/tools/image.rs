//! `generate_image`: a model draws a picture with Gemini (through Relay). The picture is shown to
//! him as it develops; the model reads back only ids and sizes, never the bytes.

use std::sync::Arc;

use async_trait::async_trait;
use serde_json::{Value, json};

use super::{Effect, Tool, ToolCtx, ToolError, ToolOutput};
use crate::images::{ChatImages, DrawArgs};
use crate::model::ToolSpec;
use crate::providers::image::ASPECTS;
use crate::store::{ImageSource, StoreError};

/// The tool's name, which a locked chat refuses.
pub const GENERATE_IMAGE: &str = "generate_image";
/// How the server names the calls the Image chip makes (a model's calls never start so).
pub const CHIP_CALL: &str = "chip-";

pub struct GenerateImage {
    images: Arc<ChatImages>,
}

impl GenerateImage {
    #[must_use]
    pub fn new(images: Arc<ChatImages>) -> Self {
        Self { images }
    }
}

#[async_trait]
impl Tool for GenerateImage {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: GENERATE_IMAGE,
            description: "Draw a picture with Gemini. Write the drawing prompt yourself: subject, \
                          style, composition, colours. The user watches it develop and sees the \
                          result; you get back its id (img_...) and size. To change or vary a \
                          picture from this chat, pass its id as from_image; to draw from others, \
                          pass their ids as reference_images. One request takes about a minute.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "prompt": { "type": "string", "description": "What to draw." },
                    "aspect_ratio": { "type": "string", "enum": ASPECTS },
                    "count": { "type": "integer", "minimum": 1, "maximum": 2 },
                    "from_image": { "type": "string", "description": "An image id of this chat to edit or vary." },
                    "reference_images": { "type": "array", "items": { "type": "string" }, "maxItems": 5 }
                },
                "required": ["prompt"]
            }),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Change
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let mut args: DrawArgs = serde_json::from_value(arguments)?;
        // The Image chip's calls are named by the server; only they come from his own buttons.
        let source = if ctx.call_id.starts_with(CHIP_CALL) {
            ImageSource::Chip
        } else {
            // A model does not make versions of a card; that is his Regenerate.
            args.version_of = None;
            ImageSource::Tool
        };
        let result = self
            .images
            .draw(ctx.session, &ctx.call_id, args, source, &ctx.events)
            .await;
        if result.ok {
            Ok(result.text.into())
        } else {
            Err(ToolError::Store(StoreError::Invalid(result.text)))
        }
    }
}
