//! A picture of a project's page, taken through Comma, for a post whose content needs to be
//! seen when no file in his clone and no proof picture supplies one. Comma opens the page in his
//! browser (`navigate`) and takes the picture (`screenshot`); its answer names the file.
//!
//! The pipeline reaches it through [`Capture`], so tests put a stand-in there and nothing is
//! ever opened in a browser by a test.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use async_trait::async_trait;
use serde_json::{Value, json};

use crate::bridge::BridgeClient;

/// Takes a picture of a web page and says where the file is.
#[async_trait]
pub trait Capture: Send + Sync {
    /// The picture's file, or `None` when the page could not be opened or no picture came back.
    async fn page(&self, url: &str) -> Option<PathBuf>;
}

static PUBLISHED: OnceLock<Arc<dyn Capture>> = OnceLock::new();

/// Remembers the hook the server started with. Without one no page is ever captured.
pub fn publish(capture: Arc<dyn Capture>) {
    let _ = PUBLISHED.set(capture);
}

#[must_use]
pub fn published() -> Option<&'static dyn Capture> {
    PUBLISHED.get().map(|capture| &**capture)
}

/// The file Comma's `screenshot` answer names, from its text output.
fn image_path(reply: &str) -> Option<PathBuf> {
    let value: Value = serde_json::from_str(reply).ok()?;
    let path = value.get("image_path")?.as_str()?.trim();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

#[async_trait]
impl Capture for BridgeClient {
    async fn page(&self, url: &str) -> Option<PathBuf> {
        if let Err(error) = self.call_text("navigate", json!({ "url": url })).await {
            tracing::info!(%error, url, "Comma could not open the page for a screenshot");
            return None;
        }
        match self.call_text("screenshot", json!({})).await {
            Ok(reply) => image_path(&reply).filter(|path| path.is_file()),
            Err(error) => {
                tracing::info!(%error, url, "Comma could not take the screenshot");
                None
            }
        }
    }
}

/// The page that shows a project to a stranger: its own link, else its public GitHub repo.
#[must_use]
pub fn page_of(link: Option<&str>, github_repo: Option<&str>, is_private: bool) -> Option<String> {
    if is_private {
        return None;
    }
    link.map(str::trim)
        .filter(|link| link.starts_with("https://") || link.starts_with("http://"))
        .map(str::to_owned)
        .or_else(|| github_repo.map(|repo| format!("https://github.com/{}", repo.trim())))
}

/// Copies a captured picture into `dir` as `name`, so it is kept with his other shots. The
/// original path stands when the copy fails.
#[must_use]
pub fn keep_in(dir: &Path, name: &str, taken: &Path) -> PathBuf {
    let extension = taken
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("png");
    let kept = dir.join(format!("{name}.{extension}"));
    match std::fs::create_dir_all(dir).and_then(|()| std::fs::copy(taken, &kept)) {
        Ok(_) => kept,
        Err(error) => {
            tracing::warn!(%error, "could not copy the screenshot into the shots folder");
            taken.to_path_buf()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_screenshot_answer_names_its_file() {
        assert_eq!(
            image_path(r#"{"ok": true, "image_path": "C:/shots/a.png"}"#),
            Some(PathBuf::from("C:/shots/a.png"))
        );
        assert_eq!(image_path(r#"{"image_path": " "}"#), None);
        assert_eq!(image_path("not json"), None);
    }

    #[test]
    fn a_private_project_has_no_page_to_show() {
        assert_eq!(
            page_of(None, Some("vishu/asterick"), false).as_deref(),
            Some("https://github.com/vishu/asterick")
        );
        assert_eq!(
            page_of(Some("https://asterick.dev"), Some("vishu/asterick"), false).as_deref(),
            Some("https://asterick.dev")
        );
        assert_eq!(page_of(Some("https://asterick.dev"), None, true), None);
        assert_eq!(page_of(Some("notes.txt"), None, false), None);
    }
}
