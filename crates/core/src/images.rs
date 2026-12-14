//! Pictures in chat: one executor for the `generate_image` tool, the Image chip and pictures a
//! model drew inside an answer. It tells the card each true stage, keeps the files under the data
//! folder (`chat-images/<session>/`), and stores only ids and sizes.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::mpsc;

use crate::agent::{AgentEvent, DrawnImage, ImageMissing};
use crate::model::{ModelError, ProviderError};
use crate::providers::image::{ASPECTS, ImageAsk, ImageBytes, ImageClient, InputImage, MAX_COUNT};
use crate::store::{ChatImage, ImageSource, SessionId, Store, StoreError, typical};

/// The whole time one picture request has: Relay, the jobs API and Comma each finish inside it.
pub const DEADLINE_MS: u64 = 240_000;
/// The longest drawing prompt taken.
pub const MAX_PROMPT: usize = 4_000;
/// The preview's width, and the blur-up's longest side at most.
const PREVIEW_WIDTH: u32 = 640;
const TINY_SIDES: [u32; 4] = [24, 18, 14, 10];
/// A tiny preview is a data URL under this many characters.
const TINY_MAX: usize = 1_000;

/// The arguments of a picture request, from the tool or the chip.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct DrawArgs {
    pub prompt: String,
    #[serde(default, alias = "aspect")]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub count: Option<u32>,
    /// An image id of this chat to edit or vary.
    #[serde(default)]
    pub from_image: Option<String>,
    #[serde(default)]
    pub reference_images: Vec<String>,
    /// The card this is a new version of (Regenerate).
    #[serde(default)]
    pub version_of: Option<String>,
}

impl DrawArgs {
    /// The arguments checked, or why they cannot be drawn.
    ///
    /// # Errors
    ///
    /// An empty or overlong prompt, an aspect ratio not offered, or a count outside 1 to 2.
    pub fn checked(mut self) -> Result<Self, String> {
        self.prompt = self.prompt.trim().to_owned();
        if self.prompt.is_empty() {
            return Err("prompt is empty: say what to draw".to_owned());
        }
        if self.prompt.chars().count() > MAX_PROMPT {
            return Err(format!("prompt is over {MAX_PROMPT} characters"));
        }
        self.aspect_ratio = self
            .aspect_ratio
            .map(|ratio| ratio.trim().to_owned())
            .filter(|ratio| !ratio.is_empty() && ratio != "auto");
        if let Some(ratio) = &self.aspect_ratio
            && !ASPECTS.contains(&ratio.as_str())
        {
            return Err(format!(
                "aspect_ratio must be one of {}",
                ASPECTS.join(", ")
            ));
        }
        let count = self.count.unwrap_or(1);
        if !(1..=MAX_COUNT).contains(&count) {
            return Err(format!("count is 1 or {MAX_COUNT}"));
        }
        self.count = Some(count);
        if self.reference_images.len() > 5 {
            return Err("at most 5 reference_images".to_owned());
        }
        Ok(self)
    }
}

/// What one request came to: the text the model reads (small: ids and sizes, never bytes), and
/// whether it worked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DrawResult {
    pub ok: bool,
    pub text: String,
    pub image_ids: Vec<String>,
}

/// The size of a stored picture to serve.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    Original,
    Preview,
    Tiny,
}

/// The stages, in order; a stage is shown only when it is later than the one before.
const STAGES: [&str; 5] = ["queued", "sending", "drawing", "fetching", "saving"];

fn stage_rank(stage: &str) -> usize {
    STAGES.iter().position(|known| *known == stage).unwrap_or(0)
}

/// Comma's own phase as the card's stage.
fn comma_stage(phase: &str) -> Option<&'static str> {
    Some(match phase {
        "queued" => "queued",
        "opening" | "typing" => "sending",
        "sent" | "drawing" | "answering" | "picture-seen" => "drawing",
        "fetching" => "fetching",
        _ => return None,
    })
}

/// Codes that mean the prompt never reached Gemini, so no request was used.
fn not_sent(code: &str) -> bool {
    matches!(
        code,
        "captcha"
            | "captcha_paused"
            | "backoff"
            | "busy"
            | "not_logged_in"
            | "wrong_account"
            | "comma_offline"
            | "bridge_down"
            | "relay_down"
            | "dialog"
            | "site_not_allowed"
            | "bad_args"
            | "daily_cap"
            | "hourly_cap"
            | "model_not_found"
    )
}

/// A failure as the card shows it.
fn typed_failure(error: &ModelError) -> ProviderError {
    match error {
        ModelError::Timeout(_) => ProviderError {
            code: "timeout".to_owned(),
            message: "Still nothing after 4 minutes.".to_owned(),
            ..ProviderError::default()
        },
        ModelError::Transport(inner) if inner.is_timeout() => ProviderError {
            code: "timeout".to_owned(),
            message: "Still nothing after 4 minutes.".to_owned(),
            ..ProviderError::default()
        },
        other => other.typed().unwrap_or_else(|| ProviderError {
            code: "failed".to_owned(),
            message: other.to_string(),
            ..ProviderError::default()
        }),
    }
}

/// "0:18" for 18 s.
fn clock(elapsed: Duration) -> String {
    let seconds = elapsed.as_secs();
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

/// A picture decoded once: its size, the 640 px WebP preview and the tiny blur-up.
struct Made {
    width: u32,
    height: u32,
    preview: Vec<u8>,
    tiny: Vec<u8>,
}

fn encode_png(image: &image::DynamicImage) -> Result<Vec<u8>, image::ImageError> {
    let mut out = std::io::Cursor::new(Vec::new());
    image.write_to(&mut out, image::ImageFormat::Png)?;
    Ok(out.into_inner())
}

fn tiny_url(bytes: &[u8]) -> String {
    use base64::Engine;
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

/// Decodes `bytes` and makes its previews. A file that does not decode is not a picture.
fn develop(bytes: &[u8]) -> Result<Made, String> {
    let picture = image::load_from_memory(bytes)
        .map_err(|_| "Gemini sent something that is not a picture.".to_owned())?;
    let (width, height) = (picture.width(), picture.height());
    if width == 0 || height == 0 {
        return Err("Gemini sent an empty picture.".to_owned());
    }
    let shown = if width > PREVIEW_WIDTH {
        let tall = u32::try_from(u64::from(height) * u64::from(PREVIEW_WIDTH) / u64::from(width))
            .unwrap_or(1)
            .max(1);
        picture.resize_exact(PREVIEW_WIDTH, tall, image::imageops::FilterType::Triangle)
    } else {
        picture.clone()
    };
    let mut preview = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(shown.to_rgba8())
        .write_with_encoder(image::codecs::webp::WebPEncoder::new_lossless(&mut preview))
        .map_err(|error| format!("the preview could not be made: {error}"))?;
    let mut tiny = Vec::new();
    for side in TINY_SIDES {
        let small = image::DynamicImage::ImageRgb8(picture.thumbnail(side, side).to_rgb8());
        tiny = encode_png(&small)
            .map_err(|error| format!("the blur-up could not be made: {error}"))?;
        if tiny_url(&tiny).len() < TINY_MAX {
            break;
        }
    }
    Ok(Made {
        width,
        height,
        preview: preview.into_inner(),
        tiny,
    })
}

/// The executor every picture goes through.
pub struct ChatImages {
    /// `<data>/chat-images`.
    dir: PathBuf,
    client: Arc<dyn ImageClient>,
    store: Store,
    /// Who draws, for the rows ("relay:gemini-web").
    model: String,
    deadline_ms: u64,
    /// How often Comma's stage is asked for.
    poll: Duration,
}

impl ChatImages {
    #[must_use]
    pub fn new(dir: PathBuf, client: Arc<dyn ImageClient>, store: Store, model: &str) -> Self {
        Self {
            dir,
            client,
            store,
            model: model.to_owned(),
            deadline_ms: DEADLINE_MS,
            poll: Duration::from_secs(1),
        }
    }

    /// The time each request has, and how often its stage is asked for (tests make them short).
    #[must_use]
    pub fn with_timing(mut self, deadline_ms: u64, poll: Duration) -> Self {
        self.deadline_ms = deadline_ms;
        self.poll = poll;
        self
    }

    /// The session's own folder.
    #[must_use]
    pub fn folder(&self, session: SessionId) -> PathBuf {
        self.dir.join(session.to_string())
    }

    /// The file of `image` at `size`.
    #[must_use]
    pub fn file(&self, session: SessionId, image: &ChatImage, size: Size) -> PathBuf {
        let folder = self.folder(session);
        match size {
            Size::Original => folder.join(&image.path),
            Size::Preview => folder.join(format!("{}.preview.webp", image.id)),
            Size::Tiny => folder.join(format!("{}.tiny.png", image.id)),
        }
    }

    /// The picture's original bytes, for an edit, a save or the lightbox.
    ///
    /// # Errors
    ///
    /// An id not of this session, or a file gone from disk.
    pub async fn bytes_of(
        &self,
        session: SessionId,
        id: &str,
    ) -> Result<(ChatImage, Vec<u8>), StoreError> {
        let image =
            self.store.chat_image(session, id).await?.ok_or_else(|| {
                StoreError::Invalid(format!("there is no picture {id} in this chat"))
            })?;
        let bytes = tokio::fs::read(self.file(session, &image, Size::Original))
            .await
            .map_err(|_| StoreError::Invalid(format!("the file of picture {id} is gone")))?;
        Ok((image, bytes))
    }

    /// Removes one picture: its row and its files.
    ///
    /// # Errors
    ///
    /// The store failing; a file already gone is fine.
    pub async fn delete(&self, session: SessionId, id: &str) -> Result<bool, StoreError> {
        let Some(image) = self.store.chat_image(session, id).await? else {
            return Ok(false);
        };
        for size in [Size::Original, Size::Preview, Size::Tiny] {
            let _ = tokio::fs::remove_file(self.file(session, &image, size)).await;
        }
        self.store.delete_chat_image(session, id).await
    }

    /// Removes the session's folder, when the chat is deleted.
    pub async fn forget_session(&self, session: SessionId) {
        let _ = tokio::fs::remove_dir_all(self.folder(session)).await;
    }

    async fn inputs(
        &self,
        session: SessionId,
        args: &DrawArgs,
    ) -> Result<(Option<InputImage>, Vec<InputImage>), String> {
        let load = |id: String| async move {
            self.bytes_of(session, &id)
                .await
                .map(|(image, bytes)| InputImage {
                    mime: image.mime,
                    bytes,
                })
                .map_err(|error| error.to_string())
        };
        let from = match args.from_image.clone() {
            Some(id) => Some(load(id).await?),
            None => None,
        };
        let mut references = Vec::new();
        for id in args.reference_images.clone() {
            references.push(load(id).await?);
        }
        Ok((from, references))
    }

    /// One request, start to end, told to `events` as it goes. `call_id` names the card. When
    /// `events` closes (he pressed Stop) the request is dropped, which makes Relay cancel it in
    /// Comma, and the result says how far it got.
    pub async fn draw(
        &self,
        session: SessionId,
        call_id: &str,
        args: DrawArgs,
        source: ImageSource,
        events: &mpsc::Sender<AgentEvent>,
    ) -> DrawResult {
        let args = match args.checked() {
            Ok(args) => args,
            Err(why) => return failed_result("bad_args", &why),
        };
        let begun = Instant::now();
        let typical_ms = self
            .store
            .recent_image_times()
            .await
            .ok()
            .and_then(|times| typical(&times));
        let count = args.count.unwrap_or(1);
        let started = AgentEvent::ImageStarted {
            id: call_id.to_owned(),
            call_id: call_id.to_owned(),
            prompt: args.prompt.clone(),
            aspect: args.aspect_ratio.clone(),
            count,
            started_at: Utc::now().to_rfc3339(),
            typical_ms,
            from_image: args.from_image.clone(),
            version_of: args.version_of.clone(),
            source,
        };
        if events.send(started).await.is_err() {
            return failed_result("cancelled", "Cancelled before it was sent.");
        }
        let (from, references) = match self.inputs(session, &args).await {
            Ok(inputs) => inputs,
            Err(why) => {
                let error = ProviderError {
                    code: "bad_args".to_owned(),
                    message: why,
                    ..ProviderError::default()
                };
                return self.fail(call_id, &error, false, events).await;
            }
        };
        let ask = ImageAsk {
            prompt: args.prompt.clone(),
            aspect: args.aspect_ratio.clone(),
            count,
            from,
            references,
            request_id: format!("ast-img-{}", uuid::Uuid::new_v4().simple()),
            deadline_ms: self.deadline_ms,
        };
        let mut stage = "queued";
        self.stage(call_id, "sending", None, &mut stage, events)
            .await;
        let watched = format!("{}-0", ask.request_id);
        let generate = self.client.generate(&ask);
        tokio::pin!(generate);
        let mut ticker = tokio::time::interval(self.poll);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let outcome = loop {
            tokio::select! {
                outcome = &mut generate => break Some(outcome),
                _ = ticker.tick() => {
                    let progress = tokio::time::timeout(Duration::from_millis(1_500), self.client.progress(&watched)).await.ok().flatten();
                    if let Some(progress) = progress
                        && let Some(next) = comma_stage(&progress.stage)
                    {
                        self.stage(call_id, next, progress.ahead, &mut stage, events).await;
                    }
                }
                () = events.closed() => break None,
            }
        };
        let Some(outcome) = outcome else {
            // Stopped: dropping the request makes Relay tell Comma to stop and delete the chat.
            let sent = stage_rank(stage) >= stage_rank("drawing");
            let mut words = format!("Cancelled after {}.", clock(begun.elapsed()));
            if sent {
                words.push_str(" This used one request.");
            }
            return failed_result("cancelled", &words);
        };
        let drawn = match outcome {
            Ok(drawn) => drawn,
            Err(error) => {
                let typed = typed_failure(&error);
                let sent = !not_sent(&typed.code) || stage_rank(stage) >= stage_rank("drawing");
                return self.fail(call_id, &typed, sent, events).await;
            }
        };
        self.settle(
            session, call_id, &args, source, drawn, begun, &mut stage, events,
        )
        .await
    }

    /// The rest of a request that drew: fetch each picture, keep it, tell the card.
    #[allow(clippy::too_many_arguments)]
    async fn settle(
        &self,
        session: SessionId,
        call_id: &str,
        args: &DrawArgs,
        source: ImageSource,
        drawn: crate::providers::image::Drawn,
        begun: Instant,
        stage: &mut &'static str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> DrawResult {
        self.stage(call_id, "fetching", None, stage, events).await;
        let mut pictures = Vec::new();
        let mut missing: Vec<ProviderError> = drawn.missing.clone();
        for url in &drawn.urls {
            match self.client.fetch(url).await {
                Ok(picture) => pictures.push(picture),
                Err(error) => missing.push(typed_failure(&error)),
            }
        }
        self.stage(call_id, "saving", None, stage, events).await;
        let took_ms = u64::try_from(begun.elapsed().as_millis()).unwrap_or(u64::MAX);
        let mut kept = Vec::new();
        for picture in pictures {
            let row = Keep {
                call_id,
                prompt: &args.prompt,
                aspect: args.aspect_ratio.as_deref().unwrap_or_default(),
                parent: args.from_image.as_deref(),
                source,
                took_ms,
            };
            match self.keep(session, picture, &row).await {
                Ok(drawn) => kept.push(drawn),
                Err(why) => missing.push(ProviderError {
                    code: "bad_file".to_owned(),
                    message: why,
                    ..ProviderError::default()
                }),
            }
        }
        if kept.is_empty() {
            let first = missing.into_iter().next().unwrap_or_else(|| ProviderError {
                code: "image_unreadable".to_owned(),
                message: "Gemini drew it but the picture could not be fetched.".to_owned(),
                ..ProviderError::default()
            });
            return self.fail(call_id, &first, true, events).await;
        }
        let missing: Vec<ImageMissing> = missing
            .into_iter()
            .map(|error| ImageMissing {
                code: error.code,
                message: error.message,
            })
            .collect();
        let ids: Vec<String> = kept.iter().map(|image| image.image_id.clone()).collect();
        let text = json!({
            "images": kept.iter().map(|image| json!({ "id": image.image_id, "width": image.width, "height": image.height })).collect::<Vec<_>>(),
            "note": "shown to the user",
            "missing": missing.iter().map(|gap| json!({ "code": gap.code, "message": gap.message })).collect::<Vec<_>>(),
        });
        let done = AgentEvent::ImageDone {
            id: call_id.to_owned(),
            images: kept,
            missing,
        };
        let _ = events.send(done).await;
        DrawResult {
            ok: true,
            text: text.to_string(),
            image_ids: ids,
        }
    }

    /// Pictures a model drew inside an ordinary answer: fetched and kept like any other, shown
    /// as their own card. Their ids, for the reply's footer.
    pub async fn keep_answer(
        &self,
        session: SessionId,
        urls: &[String],
        events: &mpsc::Sender<AgentEvent>,
    ) -> Vec<String> {
        let card = format!("answer-{}", uuid::Uuid::new_v4().simple());
        let count = u32::try_from(urls.len()).unwrap_or(u32::MAX);
        let started = AgentEvent::ImageStarted {
            id: card.clone(),
            call_id: String::new(),
            prompt: String::new(),
            aspect: None,
            count,
            started_at: Utc::now().to_rfc3339(),
            typical_ms: None,
            from_image: None,
            version_of: None,
            source: ImageSource::Answer,
        };
        if events.send(started).await.is_err() {
            return Vec::new();
        }
        let mut kept = Vec::new();
        let mut missing = Vec::new();
        for url in urls {
            let picture = match self.client.fetch(url).await {
                Ok(picture) => picture,
                Err(error) => {
                    let typed = typed_failure(&error);
                    missing.push(ImageMissing {
                        code: typed.code,
                        message: typed.message,
                    });
                    continue;
                }
            };
            let row = Keep {
                call_id: "",
                prompt: "",
                aspect: "",
                parent: None,
                source: ImageSource::Answer,
                took_ms: 0,
            };
            match self.keep(session, picture, &row).await {
                Ok(drawn) => kept.push(drawn),
                Err(why) => missing.push(ImageMissing {
                    code: "bad_file".to_owned(),
                    message: why,
                }),
            }
        }
        let ids = kept.iter().map(|image| image.image_id.clone()).collect();
        let event = if kept.is_empty() {
            let first = missing.into_iter().next();
            AgentEvent::ImageFailed {
                id: card,
                code: first
                    .as_ref()
                    .map_or("image_unreadable", |gap| gap.code.as_str())
                    .to_owned(),
                message: first.map_or_else(
                    || "The picture in the answer could not be fetched.".to_owned(),
                    |gap| gap.message,
                ),
                action: None,
                retry_at: None,
                chat_url: None,
                detail: None,
                sent: true,
            }
        } else {
            AgentEvent::ImageDone {
                id: card,
                images: kept,
                missing,
            }
        };
        let _ = events.send(event).await;
        ids
    }

    async fn stage(
        &self,
        id: &str,
        next: &'static str,
        ahead: Option<u32>,
        stage: &mut &'static str,
        events: &mpsc::Sender<AgentEvent>,
    ) {
        // Never backwards, but for "queued": said again to tell how many are ahead, and after
        // "sending" when Relay or Comma holds the request for a free Gemini tab (the card would
        // otherwise say "Sending the prompt" all the while it waits).
        let moved = stage_rank(next) > stage_rank(stage)
            || (next == "queued" && (ahead.is_some() || *stage == "sending"));
        if !moved {
            return;
        }
        *stage = next;
        let _ = events
            .send(AgentEvent::ImageStage {
                id: id.to_owned(),
                stage: next.to_owned(),
                at: Utc::now().to_rfc3339(),
                ahead,
            })
            .await;
    }

    async fn fail(
        &self,
        id: &str,
        error: &ProviderError,
        sent: bool,
        events: &mpsc::Sender<AgentEvent>,
    ) -> DrawResult {
        let _ = events
            .send(AgentEvent::ImageFailed {
                id: id.to_owned(),
                code: error.code.clone(),
                message: error.message.clone(),
                action: error.action.clone(),
                retry_at: error.retry_at.clone(),
                chat_url: error.chat_url.clone(),
                detail: error.detail.clone(),
                sent,
            })
            .await;
        let mut result = failed_result(&error.code, &error.message);
        if let Some(detail) = &error.detail {
            result.text = json!({ "error": { "code": error.code, "message": error.message, "detail": detail } })
                .to_string();
        }
        result
    }

    /// Writes the picture and its previews, then its row.
    async fn keep(
        &self,
        session: SessionId,
        picture: ImageBytes,
        row: &Keep<'_>,
    ) -> Result<DrawnImage, String> {
        let id = format!("img_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        let folder = self.folder(session);
        let (bytes, mime, ext) = (picture.bytes, picture.mime, picture.ext);
        let size = bytes.len();
        let (made, bytes) =
            tokio::task::spawn_blocking(move || develop(&bytes).map(|made| (made, bytes)))
                .await
                .map_err(|error| error.to_string())??;
        let name = format!("{id}.{ext}");
        write_files(&folder, &name, &id, &bytes, &made)
            .await
            .map_err(|error| format!("the picture could not be saved: {error}"))?;
        let image = ChatImage {
            id: id.clone(),
            call_id: row.call_id.to_owned(),
            path: name,
            mime: mime.to_owned(),
            width: made.width,
            height: made.height,
            bytes: u64::try_from(size).unwrap_or(u64::MAX),
            prompt: row.prompt.to_owned(),
            aspect: row.aspect.to_owned(),
            model: self.model.clone(),
            parent_id: row.parent.map(str::to_owned),
            source: row.source,
            took_ms: row.took_ms,
            created_at: Utc::now(),
        };
        self.store
            .add_chat_image(session, image)
            .await
            .map_err(|error| error.to_string())?;
        Ok(DrawnImage {
            image_id: id,
            width: made.width,
            height: made.height,
            tiny: tiny_url(&made.tiny),
        })
    }
}

/// What a kept picture's row says besides its file.
struct Keep<'a> {
    call_id: &'a str,
    prompt: &'a str,
    aspect: &'a str,
    parent: Option<&'a str>,
    source: ImageSource,
    took_ms: u64,
}

async fn write_files(
    folder: &Path,
    name: &str,
    id: &str,
    bytes: &[u8],
    made: &Made,
) -> std::io::Result<()> {
    tokio::fs::create_dir_all(folder).await?;
    tokio::fs::write(folder.join(name), bytes).await?;
    tokio::fs::write(folder.join(format!("{id}.preview.webp")), &made.preview).await?;
    tokio::fs::write(folder.join(format!("{id}.tiny.png")), &made.tiny).await
}

fn failed_result(code: &str, message: &str) -> DrawResult {
    DrawResult {
        ok: false,
        text: json!({ "error": { "code": code, "message": message } }).to_string(),
        image_ids: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;

    use super::*;
    use crate::providers::image::{Drawn, Progress, sniff};

    /// A picture of `width` x `height`, as PNG bytes.
    fn png(width: u32, height: u32) -> Vec<u8> {
        let picture =
            image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(width, height, |x, y| {
                image::Rgb([
                    u8::try_from(x % 256).unwrap(),
                    u8::try_from(y % 256).unwrap(),
                    90,
                ])
            }));
        encode_png(&picture).unwrap()
    }

    struct Stub {
        reply: Mutex<Option<Result<Drawn, ModelError>>>,
        bytes: Vec<u8>,
        stages: Mutex<Vec<&'static str>>,
        asked: Mutex<Vec<ImageAsk>>,
        hold: Duration,
    }

    impl Stub {
        fn new(reply: Result<Drawn, ModelError>, bytes: Vec<u8>) -> Self {
            Self {
                reply: Mutex::new(Some(reply)),
                bytes,
                stages: Mutex::new(vec!["queued", "typing", "drawing", "fetching"]),
                asked: Mutex::new(Vec::new()),
                hold: Duration::from_millis(60),
            }
        }
    }

    #[async_trait]
    impl ImageClient for Stub {
        async fn generate(&self, ask: &ImageAsk) -> Result<Drawn, ModelError> {
            self.asked.lock().unwrap().push(ask.clone());
            tokio::time::sleep(self.hold).await;
            self.reply.lock().unwrap().take().unwrap()
        }

        async fn fetch(&self, _url: &str) -> Result<ImageBytes, ModelError> {
            crate::providers::image::checked(self.bytes.clone()).map_err(ModelError::Provider)
        }

        async fn progress(&self, _request_id: &str) -> Option<Progress> {
            let mut stages = self.stages.lock().unwrap();
            (!stages.is_empty()).then(|| Progress {
                stage: stages.remove(0).to_owned(),
                ahead: None,
            })
        }
    }

    fn drawn(urls: usize) -> Drawn {
        Drawn {
            urls: (0..urls)
                .map(|n| format!("http://relay/files/{n}.png"))
                .collect(),
            missing: Vec::new(),
            model: "relay:gemini-web".to_owned(),
        }
    }

    async fn rig(stub: Stub) -> (ChatImages, Store, SessionId, PathBuf) {
        let store = Store::open_in_memory().unwrap();
        let session = store.create_session().await.unwrap();
        let dir =
            std::env::temp_dir().join(format!("asterick-images-{}", uuid::Uuid::new_v4().simple()));
        let images = ChatImages::new(
            dir.clone(),
            Arc::new(stub),
            store.clone(),
            "relay:gemini-web",
        )
        .with_timing(10_000, Duration::from_millis(10));
        (images, store, session, dir)
    }

    fn args(prompt: &str) -> DrawArgs {
        DrawArgs {
            prompt: prompt.to_owned(),
            aspect_ratio: Some("16:9".to_owned()),
            ..DrawArgs::default()
        }
    }

    async fn collect(mut receiver: mpsc::Receiver<AgentEvent>) -> Vec<AgentEvent> {
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        events
    }

    #[tokio::test]
    async fn a_picture_walks_its_stages_and_keeps_only_ids_in_the_database() {
        let (images, store, session, dir) = rig(Stub::new(Ok(drawn(1)), png(1344, 768))).await;
        let (sender, receiver) = mpsc::channel(64);
        let result = images
            .draw(
                session,
                "call-1",
                args("a red fox"),
                ImageSource::Chip,
                &sender,
            )
            .await;
        drop(sender);
        let events = collect(receiver).await;
        assert!(result.ok, "{}", result.text);
        assert!(
            result.text.len() < 1_024 && !result.text.contains("base64"),
            "{}",
            result.text
        );
        let stages: Vec<&str> = events
            .iter()
            .filter_map(|event| match event {
                AgentEvent::ImageStage { stage, .. } => Some(stage.as_str()),
                _ => None,
            })
            .collect();
        // Comma said it waited for a tab first: the card says so, then moves on as Gemini works.
        assert_eq!(stages, ["sending", "queued", "sending", "drawing", "fetching", "saving"]);
        let Some(AgentEvent::ImageDone { images: done, .. }) = events.last() else {
            panic!("no done: {events:?}");
        };
        assert_eq!((done[0].width, done[0].height), (1344, 768));
        assert!(done[0].tiny.len() < TINY_MAX, "{}", done[0].tiny.len());
        let row = store
            .chat_image(session, &done[0].image_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (row.source, row.aspect.as_str()),
            (ImageSource::Chip, "16:9")
        );
        let preview = std::fs::read(images.file(session, &row, Size::Preview)).unwrap();
        assert_eq!(sniff(&preview), Some(("image/webp", "webp")));
        assert!(images.file(session, &row, Size::Original).exists());
        assert!(images.delete(session, &row.id).await.unwrap());
        assert!(!images.file(session, &row, Size::Original).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_refusal_says_geminis_words_and_counts_as_sent() {
        let refusal = ModelError::Provider(Box::new(ProviderError {
            status: 422,
            code: "refused".to_owned(),
            message: "Gemini would not draw this".to_owned(),
            detail: Some("I can't draw that.".to_owned()),
            ..ProviderError::default()
        }));
        let (images, _, session, dir) = rig(Stub::new(Err(refusal), Vec::new())).await;
        let (sender, receiver) = mpsc::channel(64);
        let result = images
            .draw(session, "call-2", args("x"), ImageSource::Tool, &sender)
            .await;
        drop(sender);
        assert!(!result.ok);
        assert!(result.text.contains("I can't draw that."));
        let events = collect(receiver).await;
        assert!(
            matches!(events.last(), Some(AgentEvent::ImageFailed { code, sent: true, detail: Some(_), .. }) if code == "refused")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn not_a_picture_is_a_bad_file_and_nothing_is_saved() {
        let (images, store, session, dir) =
            rig(Stub::new(Ok(drawn(1)), b"<html>nope</html>".to_vec())).await;
        let (sender, receiver) = mpsc::channel(64);
        let result = images
            .draw(session, "call-3", args("x"), ImageSource::Tool, &sender)
            .await;
        drop(sender);
        assert!(!result.ok);
        assert_eq!(store.chat_images(session).await.unwrap(), Vec::new());
        let events = collect(receiver).await;
        assert!(
            matches!(events.last(), Some(AgentEvent::ImageFailed { code, .. }) if code == "bad_file")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_stop_drops_the_request_and_says_how_far_it_got() {
        let mut stub = Stub::new(Ok(drawn(1)), png(10, 10));
        stub.hold = Duration::from_secs(30);
        let (images, _, session, dir) = rig(stub).await;
        let (sender, mut receiver) = mpsc::channel(64);
        let stop = tokio::spawn(async move {
            // He presses Stop once Gemini is drawing.
            while let Some(event) = receiver.recv().await {
                if matches!(&event, AgentEvent::ImageStage { stage, .. } if stage == "drawing") {
                    break;
                }
            }
        });
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            images.draw(session, "call-4", args("x"), ImageSource::Chip, &sender),
        )
        .await
        .unwrap();
        stop.await.unwrap();
        assert!(!result.ok);
        assert!(
            result.text.contains("Cancelled after 0:0"),
            "{}",
            result.text
        );
        assert!(result.text.contains("This used one request."));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn arguments_are_checked_before_anything_is_sent() {
        assert!(args("  ").checked().is_err());
        let mut wrong = args("x");
        wrong.aspect_ratio = Some("21:9".to_owned());
        assert!(wrong.checked().unwrap_err().contains("16:9"));
        let mut many = args("x");
        many.count = Some(3);
        assert!(many.checked().is_err());
        let mut auto = args("x");
        auto.aspect_ratio = Some("auto".to_owned());
        assert_eq!(auto.checked().unwrap().aspect_ratio, None);
    }
}
