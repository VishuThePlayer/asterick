//! Drawing pictures: [`ImageClient`] and Relay's image endpoints on Gemini web ([`RelayImages`]).
//! Pictures come back as addresses and are fetched at once; nothing is base64 on the way.

use std::time::Duration;

use async_trait::async_trait;
use serde_json::{Value, json};

use crate::model::{ModelError, ProviderError};

/// The aspect ratios a picture may ask for.
pub const ASPECTS: [&str; 5] = ["16:9", "1:1", "4:5", "3:2", "2:3"];
/// The largest picture taken, in bytes.
pub const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
/// At most this many pictures per request on Gemini web: Relay runs each in its own chat and
/// there are only two tabs, so more would queue behind itself.
pub const MAX_COUNT: u32 = 2;

/// One request for pictures.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageAsk {
    pub prompt: String,
    pub aspect: Option<String>,
    pub count: u32,
    /// The picture to edit or vary, as its bytes and type.
    pub from: Option<InputImage>,
    /// More pictures to draw from.
    pub references: Vec<InputImage>,
    /// One id for the request end to end: Relay runs picture n as `<id>-<n>`.
    pub request_id: String,
    /// The time the whole request has, in ms.
    pub deadline_ms: u64,
    /// `auto`, `opaque` or `transparent`; `None` leaves the model's own. Only AI Studio's Nano
    /// Banana 3 has the setting; elsewhere it is not sent.
    pub background: Option<String>,
    /// `1K` or `2K`; `None` is 1K. 2K is only on AI Studio's Nano Banana 3.
    pub resolution: Option<String>,
}

/// The backgrounds a picture may ask for.
pub const BACKGROUNDS: [&str; 3] = ["auto", "opaque", "transparent"];
/// The resolutions a picture may ask for.
pub const RESOLUTIONS: [&str; 2] = ["1K", "2K"];

/// A picture sent with a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InputImage {
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// A drawn picture, checked: its bytes are a PNG, JPEG or WebP.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageBytes {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub ext: &'static str,
}

/// What came back: where to fetch the pictures, and why any asked for are missing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Drawn {
    pub urls: Vec<String>,
    pub missing: Vec<ProviderError>,
    /// Who drew them ("relay:gemini-web").
    pub model: String,
}

/// Where a request is, as Comma last said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progress {
    pub stage: String,
    pub ahead: Option<u32>,
}

#[async_trait]
pub trait ImageClient: Send + Sync {
    /// Asks for the pictures; at least one address comes back, or the reason none did.
    async fn generate(&self, ask: &ImageAsk) -> Result<Drawn, ModelError>;

    /// One picture's bytes, checked to be a picture.
    async fn fetch(&self, url: &str) -> Result<ImageBytes, ModelError>;

    /// Comma's last stage for `request_id`; `None` when it says nothing (yet).
    async fn progress(&self, _request_id: &str) -> Option<Progress> {
        None
    }
}

/// The type of `bytes` by their first bytes: PNG, JPEG or WebP, else `None`.
#[must_use]
pub fn sniff(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("image/png", "png"))
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(("image/jpeg", "jpg"))
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else {
        None
    }
}

/// A picture checked for its type and size.
///
/// # Errors
///
/// `bad_file` when it is not a PNG, JPEG or WebP, or is over 20 MB.
pub fn checked(bytes: Vec<u8>) -> Result<ImageBytes, Box<ProviderError>> {
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(Box::new(too_big()));
    }
    let (mime, ext) = sniff(&bytes)
        .ok_or_else(|| Box::new(bad_file("Gemini sent something that is not a picture.")))?;
    Ok(ImageBytes { bytes, mime, ext })
}

fn bad_file(message: &str) -> ProviderError {
    ProviderError {
        status: 502,
        code: "bad_file".to_owned(),
        message: message.to_owned(),
        ..ProviderError::default()
    }
}

fn too_big() -> ProviderError {
    bad_file("Gemini sent a picture over 20 MB; it was not kept.")
}

/// Relay's `/v1/images/generations` and `/v1/images/edits`, always `response_format: url`.
pub struct RelayImages {
    http: reqwest::Client,
    /// `http://127.0.0.1:8799/v1`.
    base: String,
    caller: String,
    /// `gemini-web` or `gemini-web:<name>`.
    model: String,
}

impl RelayImages {
    #[must_use]
    pub fn new(http: reqwest::Client, base: &str, caller: &str, model: &str) -> Self {
        Self {
            http,
            base: base.trim_end_matches('/').to_owned(),
            caller: caller.to_owned(),
            model: model.to_owned(),
        }
    }

    fn fields(&self, ask: &ImageAsk) -> Vec<(&'static str, String)> {
        let mut fields = vec![
            ("model", self.model.clone()),
            ("prompt", ask.prompt.clone()),
            ("n", ask.count.clamp(1, MAX_COUNT).to_string()),
            ("response_format", "url".to_owned()),
            ("request_id", ask.request_id.clone()),
            ("deadline_ms", ask.deadline_ms.to_string()),
        ];
        if let Some(aspect) = &ask.aspect {
            fields.push(("aspect_ratio", aspect.clone()));
        }
        fields
    }

    async fn post(&self, ask: &ImageAsk) -> Result<reqwest::Response, ModelError> {
        let timeout = Duration::from_millis(ask.deadline_ms.saturating_add(30_000));
        let pictures: Vec<&InputImage> = ask.from.iter().chain(&ask.references).collect();
        let request = if pictures.is_empty() {
            let mut body = json!({});
            for (name, value) in self.fields(ask) {
                body[name] = match name {
                    "n" | "deadline_ms" => json!(value.parse::<u64>().unwrap_or(1)),
                    _ => json!(value),
                };
            }
            self.http
                .post(format!("{}/images/generations", self.base))
                .json(&body)
        } else {
            let (boundary, body) = multipart(&self.fields(ask), &pictures);
            self.http
                .post(format!("{}/images/edits", self.base))
                .header(
                    "content-type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body)
        };
        let url = format!("{}/images", self.base);
        request
            .header("x-caller", &self.caller)
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    ModelError::Timeout(timeout.as_secs())
                } else {
                    ModelError::from_relay(error, &url)
                }
            })
    }

    async fn fetch_bytes(&self, url: &str) -> Result<ImageBytes, ModelError> {
        let response = self
            .http
            .get(url)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|error| ModelError::from_relay(error, url))?;
        if !response.status().is_success() {
            return Err(ModelError::Provider(Box::new(ProviderError {
                status: 502,
                code: "image_unreadable".to_owned(),
                message: "Gemini drew it but the picture could not be fetched from Relay."
                    .to_owned(),
                ..ProviderError::default()
            })));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_IMAGE_BYTES as u64)
        {
            return Err(ModelError::Provider(Box::new(too_big())));
        }
        let bytes = response.bytes().await?.to_vec();
        checked(bytes).map_err(ModelError::Provider)
    }
}

/// A `multipart/form-data` body of `fields` and `images` (as `image`), and its boundary.
fn multipart(fields: &[(&str, String)], images: &[&InputImage]) -> (String, Vec<u8>) {
    let boundary = format!("asterick-{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::new();
    for (name, value) in fields {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\ncontent-disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    }
    for (index, image) in images.iter().enumerate() {
        let ext = sniff(&image.bytes).map_or("png", |(_, ext)| ext);
        body.extend_from_slice(
            format!(
                "--{boundary}\r\ncontent-disposition: form-data; name=\"image\"; filename=\"input-{index}.{ext}\"\r\ncontent-type: {}\r\n\r\n",
                image.mime
            )
            .as_bytes(),
        );
        body.extend_from_slice(&image.bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (boundary, body)
}

/// Relay's answer as the picture addresses and the reasons for missing ones.
fn addresses(reply: &Value) -> (Vec<String>, Vec<ProviderError>) {
    let urls = reply["data"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|item| item["url"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let missing = reply["missing"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|error| {
                    ProviderError::from_body(502, &json!({ "error": error }).to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    (urls, missing)
}

#[async_trait]
impl ImageClient for RelayImages {
    async fn generate(&self, ask: &ImageAsk) -> Result<Drawn, ModelError> {
        let response = self.post(ask).await?;
        let status = response.status();
        let body = response.text().await?;
        if !status.is_success() {
            return Err(ProviderError::from_body(status.as_u16(), &body).map_or(
                ModelError::Status {
                    status: status.as_u16(),
                    body,
                },
                |typed| ModelError::Provider(Box::new(typed)),
            ));
        }
        let reply: Value = serde_json::from_str(&body)?;
        let (urls, missing) = addresses(&reply);
        if urls.is_empty() {
            return Err(ModelError::Provider(Box::new(
                missing.into_iter().next().unwrap_or_else(|| ProviderError {
                    status: 422,
                    code: "no_image".to_owned(),
                    message: "Gemini made no picture.".to_owned(),
                    ..ProviderError::default()
                }),
            )));
        }
        Ok(Drawn {
            urls,
            missing,
            model: format!("relay:{}", self.model),
        })
    }

    async fn fetch(&self, url: &str) -> Result<ImageBytes, ModelError> {
        self.fetch_bytes(url).await
    }

    async fn progress(&self, request_id: &str) -> Option<Progress> {
        let reply: Value = self
            .http
            .get(format!("{}/progress/{request_id}", self.base))
            .header("x-caller", &self.caller)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()
            .filter(|response| response.status().is_success())?
            .json()
            .await
            .ok()?;
        Some(Progress {
            stage: reply["stage"].as_str()?.to_owned(),
            ahead: reply["ahead"].as_u64().and_then(|n| u32::try_from(n).ok()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_png_jpeg_and_webp_under_the_cap_are_pictures() {
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\nrest"), Some(("image/png", "png")));
        assert_eq!(
            sniff(&[0xff, 0xd8, 0xff, 0xe0]),
            Some(("image/jpeg", "jpg"))
        );
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some(("image/webp", "webp")));
        assert_eq!(sniff(b"<html>"), None);
        assert_eq!(checked(b"<html>".to_vec()).unwrap_err().code, "bad_file");
        let mut big = b"\x89PNG\r\n\x1a\n".to_vec();
        big.resize(MAX_IMAGE_BYTES + 1, 0);
        assert!(checked(big).unwrap_err().message.contains("20 MB"));
    }

    #[test]
    fn an_edit_is_a_multipart_form_with_the_picture() {
        let picture = InputImage {
            mime: "image/png".to_owned(),
            bytes: b"\x89PNG\r\n\x1a\nxx".to_vec(),
        };
        let (boundary, body) = multipart(&[("prompt", "blue".to_owned())], &[&picture]);
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("name=\"prompt\"\r\n\r\nblue\r\n"));
        assert!(text.contains("name=\"image\"; filename=\"input-0.png\""));
        assert!(text.ends_with(&format!("--{boundary}--\r\n")));
    }

    #[test]
    fn relays_answer_gives_addresses_and_why_others_are_missing() {
        let reply = json!({ "data": [{ "url": "http://x/files/a.png" }], "missing": [{ "code": "timeout", "message": "slow" }] });
        let (urls, missing) = addresses(&reply);
        assert_eq!(urls, ["http://x/files/a.png"]);
        assert_eq!(missing[0].code, "timeout");
    }
}
