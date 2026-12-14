//! `generate_image`: a model draws a picture on the image route's step, Gemini web or AI Studio.
//! The picture is shown to him as it develops; the model reads back only ids and sizes, never the
//! bytes. Its words and arguments follow the step: only Nano Banana 3 on AI Studio has a
//! background setting and 2K, so only it is told of them.

use std::sync::Arc;

use async_trait::async_trait;
use serde_json::{Value, json};

use super::{Effect, Tool, ToolCtx, ToolError, ToolOutput};
use crate::images::{ChatImages, DrawArgs};
use crate::model::ToolSpec;
use crate::providers::image::{ASPECTS, BACKGROUNDS, RESOLUTIONS};
use crate::store::{ImageSource, StoreError};

/// The tool's name, which a locked chat refuses.
pub const GENERATE_IMAGE: &str = "generate_image";
/// How the server names the calls the Image chip makes (a model's calls never start so).
pub const CHIP_CALL: &str = "chip-";

/// The image route's step that has the background setting and 2K.
const NANO_BANANA_3: &str = "comma:aistudio:gemini-nano-banana-3";

const GEMINI_WEB_WORDS: &str = "Draw a picture with Gemini. Write the drawing prompt yourself: \
                                subject, style, composition, colours. The user watches it develop \
                                and sees the result; you get back its id (img_...) and size. To \
                                change or vary a picture from this chat, pass its id as \
                                from_image; to draw from others, pass their ids as \
                                reference_images. One request takes about a minute.";

const NANO_BANANA_3_WORDS: &str = "Draw a picture with Nano Banana 3 in Google AI Studio. Write \
                                   the drawing prompt yourself: subject, style, composition, \
                                   colours. aspect_ratio is set on the model itself. For a \
                                   sticker, logo, icon or cut-out ask background transparent (a \
                                   PNG with alpha); ask resolution 2K only for a large or finely \
                                   detailed picture. The user watches it develop and sees the \
                                   result; you get back its id (img_...) and size. To change or \
                                   vary a picture from this chat, pass its id as from_image; to \
                                   draw from others, pass their ids as reference_images. One \
                                   picture takes about a minute; two are drawn one after the \
                                   other.";

const AISTUDIO_WORDS: &str = "Draw a picture with Gemini 3.1 Flash Image in Google AI Studio, at \
                              1K. Write the drawing prompt yourself: subject, style, \
                              composition, colours. aspect_ratio is set on the model itself. It \
                              has no background setting: describe the backdrop in the prompt. \
                              The user watches it develop and sees the result; you get back its \
                              id (img_...) and size. To change or vary a picture from this chat, \
                              pass its id as from_image; to draw from others, pass their ids as \
                              reference_images. One picture takes about a minute; two are drawn \
                              one after the other.";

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
        let model = self.images.model();
        let mut properties = json!({
            "prompt": { "type": "string", "description": "What to draw." },
            "aspect_ratio": { "type": "string", "enum": ASPECTS },
            "count": { "type": "integer", "minimum": 1, "maximum": 2 },
            "from_image": { "type": "string", "description": "An image id of this chat to edit or vary." },
            "reference_images": { "type": "array", "items": { "type": "string" }, "maxItems": 5 }
        });
        let description = if model == NANO_BANANA_3 {
            properties["background"] = json!({
                "type": "string",
                "enum": BACKGROUNDS,
                "description": "transparent for a sticker, logo, icon or cut-out (a PNG with alpha); opaque for a filled backdrop; leave it out to let the model choose."
            });
            properties["resolution"] = json!({
                "type": "string",
                "enum": RESOLUTIONS,
                "description": "1K unless he wants it large or finely detailed; 2K takes longer."
            });
            NANO_BANANA_3_WORDS
        } else if model.starts_with("comma:aistudio:") {
            AISTUDIO_WORDS
        } else {
            GEMINI_WEB_WORDS
        };
        ToolSpec {
            name: GENERATE_IMAGE,
            description,
            parameters: json!({
                "type": "object",
                "properties": properties,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ModelError;
    use crate::providers::image::{Drawn, ImageAsk, ImageBytes, ImageClient};

    struct Never;

    #[async_trait]
    impl ImageClient for Never {
        async fn generate(&self, _ask: &ImageAsk) -> Result<Drawn, ModelError> {
            Err(ModelError::Stream("never".to_owned()))
        }

        async fn fetch(&self, _url: &str) -> Result<ImageBytes, ModelError> {
            Err(ModelError::Stream("never".to_owned()))
        }
    }

    fn spec_for(model: &str) -> ToolSpec {
        let store = crate::store::Store::open_in_memory().unwrap();
        let images = ChatImages::new(std::env::temp_dir(), Arc::new(Never), store, model);
        GenerateImage::new(Arc::new(images)).spec()
    }

    /// Background and 2K are offered only where the step has them; Gemini web's words are as
    /// they were.
    #[test]
    fn the_words_follow_the_image_route_s_step() {
        let nano = spec_for("comma:aistudio:gemini-nano-banana-3");
        assert!(nano.description.contains("transparent") && nano.description.contains("2K"));
        assert_eq!(nano.parameters["properties"]["background"]["enum"], json!(BACKGROUNDS));
        assert_eq!(nano.parameters["properties"]["resolution"]["enum"], json!(RESOLUTIONS));
        for model in ["comma:aistudio:gemini-3.1-flash-image", "comma:gemini-web", "relay:gemini-web"] {
            let spec = spec_for(model);
            let properties = &spec.parameters["properties"];
            assert!(properties.get("background").is_none() && properties.get("resolution").is_none(), "{model}");
            assert!(!spec.description.contains("2K") && !spec.description.contains("transparent"), "{model}");
        }
        assert!(spec_for("comma:gemini-web").description.starts_with("Draw a picture with Gemini. "));
    }
}
