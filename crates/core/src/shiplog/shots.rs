//! Screenshots of his own app for ship-log posts: headless Chrome with a fresh profile opens one
//! screen of the local Asterick (`/shot/<screen>`, dark, 1200 px wide, without the sidebar) and
//! saves it.
//!
//! The page is read as text first. A never-mention term, a secret, an e-mail address or a local
//! path on it stops the capture, so no picture is taken of anything that must not be posted. The
//! shot pages never show keys (Settings shows only which model does which work).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{LazyLock, OnceLock};
use std::time::Duration;

use regex::Regex;
use tokio::process::Command;

use crate::privacy::{self, NeverMention};
use crate::store::MediaFile;

const CHROME_TIMEOUT: Duration = Duration::from_secs(45);
const WIDTH: u32 = 1200;
const HEIGHT: u32 = 900;
/// Time the page gets to load its data before it is read.
const SETTLE_MS: u32 = 9000;

/// Where to find Chrome and the app, and where shots go.
#[derive(Debug, Clone)]
pub struct ShotConfig {
    pub chrome: PathBuf,
    /// The running Asterick, e.g. `http://127.0.0.1:8790`.
    pub app: String,
    pub dir: PathBuf,
}

static PUBLISHED: OnceLock<ShotConfig> = OnceLock::new();

/// Remembers the shot settings the server started with, so a "measured" post can get its proof
/// picture from the post pipeline. Without it no picture is taken.
pub fn publish(config: ShotConfig) {
    let _ = PUBLISHED.set(config);
}

#[must_use]
pub fn published() -> Option<&'static ShotConfig> {
    PUBLISHED.get()
}

/// A screen of the app a post can show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    /// Settings, "Who does what": which model does each kind of work.
    Routing,
    /// The Automation timeline, with the model of each step.
    Automation,
    /// The Learned page: rules, lessons, the reviewer.
    Learned,
    /// Your posts: impressions, medians, engagement.
    Analytics,
}

impl Screen {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Routing => "routing",
            Self::Automation => "automation",
            Self::Learned => "learned",
            Self::Analytics => "analytics",
        }
    }

    #[must_use]
    pub fn why(self) -> &'static str {
        match self {
            Self::Routing => "which model does each kind of work",
            Self::Automation => "the autopilot's timeline, step by step",
            Self::Learned => "what the learner has learned",
            Self::Analytics => "how his posts are doing",
        }
    }
}

static WORDS: LazyLock<Vec<(Screen, Regex)>> = LazyLock::new(|| {
    [
        (
            Screen::Routing,
            r"(?i)\b(glm|gemini|groq|openrouter|relay|claude|local model|llama|gpu|routing|route|provider|cloud|quota|rate limit|429)",
        ),
        (
            Screen::Automation,
            r"(?i)\b(autopilot|timeline|replies|reply loop|schedul|posts? (by )?itself|press(es)? post|comma)",
        ),
        (
            Screen::Learned,
            r"(?i)\b(learn|reviewer|lesson|rule|voice|judge|calibrat)",
        ),
        (
            Screen::Analytics,
            r"(?i)\b(views|impressions|engagement|followers|analytics|median)",
        ),
    ]
    .into_iter()
    .filter_map(|(screen, pattern)| Regex::new(pattern).ok().map(|regex| (screen, regex)))
    .collect()
});

/// The screen that shows what an Asterick story is about, or `None` when no screen does: then the
/// post goes without a picture, since media only helps when it shows the point.
#[must_use]
pub fn screen_for(story: &str) -> Option<Screen> {
    WORDS
        .iter()
        .map(|(screen, words)| (*screen, words.find_iter(story).count()))
        .filter(|(_, hits)| *hits > 0)
        .max_by_key(|(_, hits)| *hits)
        .map(|(screen, _)| screen)
}

#[derive(Debug, thiserror::Error)]
pub enum ShotError {
    #[error("Chrome could not run: {0}")]
    Chrome(String),
    #[error("the screen shows {0}, so it is not captured")]
    Unsafe(String),
    #[error("the screen did not load")]
    Empty,
    #[error("the picture would not show {0}")]
    Missing(String),
}

static TAG: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"(?s)<script.*?</script>|<style.*?</style>|<[^>]+>").ok());

/// The visible text of a page's markup, roughly.
fn text_of(html: &str) -> String {
    TAG.as_ref().map_or_else(
        || html.to_owned(),
        |tag| tag.replace_all(html, " ").into_owned(),
    )
}

/// What on the page must not be in a picture, if anything.
#[must_use]
pub fn unsafe_text(page: &str, never: &NeverMention) -> Option<String> {
    if let Some(term) = never.find(page) {
        return Some(format!("a never-mention term (\"{term}\")"));
    }
    privacy::leak(page).map(str::to_owned)
}

async fn chrome(
    config: &ShotConfig,
    profile: &Path,
    args: &[String],
) -> Result<Vec<u8>, ShotError> {
    let child = Command::new(&config.chrome)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--hide-scrollbars",
            "--force-dark-mode",
        ])
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg(format!("--window-size={WIDTH},{HEIGHT}"))
        .arg(format!("--virtual-time-budget={SETTLE_MS}"))
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| ShotError::Chrome(error.to_string()))?;
    let pid = child.id();
    // On a timeout the child is dropped, and `kill_on_drop` stops that PID: a headless Chrome left
    // running would hold the profile open.
    match tokio::time::timeout(CHROME_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(output)) => Ok(output.stdout),
        Ok(Err(error)) => Err(ShotError::Chrome(error.to_string())),
        Err(_) => {
            tracing::warn!(?pid, "headless Chrome took too long and was stopped");
            Err(ShotError::Chrome(
                "it took longer than 45 seconds".to_owned(),
            ))
        }
    }
}

/// Captures one screen of the app into `config.dir` as `<name>.png`.
///
/// # Errors
/// Chrome could not run, the screen did not load, or it showed something that must not be posted.
pub async fn capture(
    config: &ShotConfig,
    screen: Screen,
    name: &str,
    never: &NeverMention,
) -> Result<MediaFile, ShotError> {
    capture_showing(config, screen, name, never, &[]).await
}

/// The numbers in `text`, whole, without thousands commas: "1,155 tokens at 32.5 tok/s" gives
/// "1155" and "32.5".
#[must_use]
pub fn numbers_in(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_digit() && c != ',' && c != '.')
        .map(|token| token.replace(',', "").trim_matches('.').to_owned())
        .filter(|token| token.chars().any(|c| c.is_ascii_digit()))
        .collect()
}

/// The first of `numbers` that `page` does not show as a whole number.
#[must_use]
pub fn missing_number<'a>(page: &str, numbers: &'a [String]) -> Option<&'a String> {
    let shown = numbers_in(page);
    numbers
        .iter()
        .find(|number| !shown.contains(&number.replace(',', "")))
}

/// Like [`capture`], but only when the page shows every one of `numbers`: a proof picture has to
/// show the number it proves.
///
/// # Errors
/// As [`capture`], or the page does not show a number.
pub async fn capture_showing(
    config: &ShotConfig,
    screen: Screen,
    name: &str,
    never: &NeverMention,
    numbers: &[String],
) -> Result<MediaFile, ShotError> {
    std::fs::create_dir_all(&config.dir).map_err(|error| ShotError::Chrome(error.to_string()))?;
    let profile = std::env::temp_dir().join(format!(
        "asterick-shot-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_millis()
    ));
    let url = format!(
        "{}/shot/{}",
        config.app.trim_end_matches('/'),
        screen.name()
    );
    let result = async {
        let dom = chrome(config, &profile, &["--dump-dom".to_owned(), url.clone()]).await?;
        let page = text_of(&String::from_utf8_lossy(&dom));
        if page.split_whitespace().count() < 20 {
            return Err(ShotError::Empty);
        }
        if let Some(what) = unsafe_text(&page, never) {
            return Err(ShotError::Unsafe(what));
        }
        if let Some(number) = missing_number(&page, numbers) {
            return Err(ShotError::Missing(number.clone()));
        }
        let path = config.dir.join(format!("{name}.png"));
        chrome(
            config,
            &profile,
            &[format!("--screenshot={}", path.display()), url.clone()],
        )
        .await?;
        if !path.exists() {
            return Err(ShotError::Empty);
        }
        Ok(MediaFile {
            project: "Asterick".to_owned(),
            path: path.display().to_string(),
            kind: "screenshot".to_owned(),
            why: format!("Asterick: {}", screen.why()),
        })
    }
    .await;
    let _ = std::fs::remove_dir_all(&profile);
    result
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Renders `excerpt` (a table or a terminal capture, as text) as a picture, for a post whose
/// number it proves. Nothing is captured when the text holds a secret, a never-mention term or
/// a local path.
///
/// # Errors
/// Chrome could not run, or the text must not be posted.
pub async fn capture_text(
    config: &ShotConfig,
    title: &str,
    excerpt: &str,
    name: &str,
    never: &NeverMention,
    project: &str,
) -> Result<MediaFile, ShotError> {
    if let Some(what) = unsafe_text(excerpt, never) {
        return Err(ShotError::Unsafe(what));
    }
    std::fs::create_dir_all(&config.dir).map_err(|error| ShotError::Chrome(error.to_string()))?;
    let stamp = format!(
        "{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_millis()
    );
    let profile = std::env::temp_dir().join(format!("asterick-shot-{stamp}"));
    let page = std::env::temp_dir().join(format!("asterick-proof-{stamp}.html"));
    let html = format!(
        "<!doctype html><meta charset=utf-8><body style=\"background:#0d1117;color:#e6edf3;font:15px/1.45 Consolas,monospace;margin:0;padding:28px;width:1140px\"><div style=\"color:#8b949e;margin-bottom:12px\">{}</div><pre style=\"margin:0;white-space:pre-wrap\">{}</pre>",
        escape(title),
        escape(excerpt)
    );
    std::fs::write(&page, html).map_err(|error| ShotError::Chrome(error.to_string()))?;
    let path = config.dir.join(format!("{name}.png"));
    let url = format!("file:///{}", page.display().to_string().replace('\\', "/"));
    let result = chrome(
        config,
        &profile,
        &[format!("--screenshot={}", path.display()), url],
    )
    .await;
    let _ = std::fs::remove_dir_all(&profile);
    let _ = std::fs::remove_file(&page);
    result?;
    if !path.exists() {
        return Err(ShotError::Empty);
    }
    Ok(MediaFile {
        project: project.to_owned(),
        path: path.display().to_string(),
        kind: "screenshot".to_owned(),
        why: title.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_screen_matches_the_story() {
        assert_eq!(
            screen_for("Running GLM-4.7-Flash locally on my laptop GPU, Gemini first"),
            Some(Screen::Routing)
        );
        assert_eq!(
            screen_for("The autopilot now presses Post itself and the timeline shows each step"),
            Some(Screen::Automation)
        );
        assert_eq!(screen_for("Renamed a module"), None);
    }

    #[test]
    fn a_proof_picture_must_show_the_number() {
        let numbers = vec!["1,155".to_owned(), "32".to_owned()];
        assert_eq!(
            missing_number("prompt 1155 tokens, 32 tok/s", &numbers),
            None
        );
        assert_eq!(
            missing_number("prompt 1155 tokens", &numbers),
            Some(&"32".to_owned())
        );
    }

    #[test]
    fn a_page_with_a_secret_or_a_never_term_is_not_captured() {
        let never = NeverMention::new(["acme".to_owned()]);
        assert!(unsafe_text("Routes: gemini, groq. Client: ACME", &never).is_some());
        assert!(unsafe_text("key sk-abcdefghijklmnopqrstuvwx", &never).is_some());
        assert_eq!(unsafe_text("post: gemini, groq, glm", &never), None);
        assert_eq!(
            text_of("<p>Who <b>does</b> what</p><script>x=1</script>")
                .split_whitespace()
                .collect::<Vec<_>>(),
            ["Who", "does", "what"]
        );
    }
}
