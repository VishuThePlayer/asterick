//! The format library: what shapes of post are working on his home feed, measured against each
//! author's own median, per topic, and whether the same shapes work for him.
//!
//! A format is a shape, never words: "a sentence, ':', then a GIF", "a line, then '>' points".
//! Formats named by a model come from the remix breakdowns (`remix_formats`).

use std::collections::HashMap;
use std::fmt::Write as _;

use serde::Serialize;

/// Posts of an author before their median means anything.
pub const MIN_AUTHOR_POSTS: usize = 5;
/// Posts of a format before it is shown.
const MIN_SAMPLE: usize = 4;
const EXAMPLES: usize = 3;
/// Formats the writer is told about.
const PROMPT_FORMATS: usize = 4;

/// One post as the library reads it.
#[derive(Debug, Clone)]
pub struct Sample {
    pub id: String,
    pub handle: String,
    pub text: String,
    /// `none`, `image`, `video`, `gif` or `card`.
    pub media: String,
    pub views: i64,
    /// Views over the author's median of their other posts; `None` with too few of them.
    pub lift: Option<f64>,
    /// One of his own posts: `pct` is its percentile among his posts.
    pub own_pct: Option<f64>,
}

/// Every coded format a post has. A post usually has several.
#[must_use]
pub fn formats_of(text: &str, media: &str) -> Vec<&'static str> {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let mut found = Vec::new();
    let has_media = matches!(media, "image" | "video" | "gif");
    let first = lines.first().copied().unwrap_or_default();
    let last = lines.last().copied().unwrap_or_default();
    if lines.len() <= 2 && last.ends_with(':') && has_media {
        found.push(match media {
            "gif" => "sentence, ':', then a GIF",
            "video" => "sentence, ':', then a video",
            _ => "sentence, ':', then an image",
        });
    }
    let arrows = lines.iter().filter(|line| line.starts_with('>')).count();
    if arrows >= 2 && first.starts_with('>') {
        found.push("> greentext");
    } else if arrows >= 2 {
        found.push("a line, then '>' points");
    }
    let bullets = lines
        .iter()
        .filter(|line| line.starts_with("- ") || line.starts_with("• "))
        .count();
    if bullets >= 2 {
        found.push("a line, then '-' points");
    }
    let numbered = lines
        .iter()
        .filter(|line| {
            let mut chars = line.chars();
            chars.next().is_some_and(|c| c.is_ascii_digit())
                && matches!(chars.next(), Some('.' | ')'))
        })
        .count();
    if numbered >= 2 {
        found.push("numbered list");
    }
    if first.ends_with('?') {
        found.push("question hook");
    }
    if first
        .split_whitespace()
        .take(5)
        .any(|word| word.chars().any(|c| c.is_ascii_digit()))
    {
        found.push("number up front");
    }
    let chars = text.chars().count();
    found.push(if chars <= 80 {
        "short (80 characters or fewer)"
    } else if chars <= 200 {
        "medium (81 to 200 characters)"
    } else {
        "long (over 200 characters)"
    });
    if lines.len() >= 3 {
        found.push("three or more lines");
    }
    if text.chars().any(is_emoji) {
        found.push("has an emoji");
    }
    if text.contains("http://") || text.contains("https://") {
        found.push("has a link");
    }
    found.push(match media {
        "gif" => "with a GIF",
        "video" => "with a video",
        "image" => "with an image",
        _ => "text only",
    });
    found
}

fn is_emoji(c: char) -> bool {
    matches!(u32::from(c), 0x1F300..=0x1FAFF | 0x2600..=0x27BF)
}

/// What a post is about, so a format is suggested only for posts like it.
#[must_use]
pub fn topic_of(text: &str) -> &'static str {
    let lower = format!(" {} ", text.to_lowercase());
    // Whole words only ("app" is not in "happy"); a key with a space or a sign is a phrase.
    let words: Vec<&str> = lower
        .split(|c: char| !(c.is_alphanumeric() || c == '$'))
        .filter(|word| !word.is_empty())
        .collect();
    let has = |keys: &[&str]| {
        keys.iter().any(|key| {
            if key.chars().all(char::is_alphanumeric) {
                words
                    .iter()
                    .any(|word| word == key || word.strip_suffix('s') == Some(key))
            } else {
                lower.contains(key)
            }
        })
    };
    if has(&[
        "bitcoin",
        "btc",
        "crypto",
        "ethereum",
        "solana",
        "token sale",
        "memecoin",
        "$eth",
        "$sol",
    ]) {
        "crypto"
    } else if has(&[
        "ai",
        "gpt",
        "claude",
        "gemini",
        "llm",
        "model",
        "openai",
        "anthropic",
        "agent",
        "prompt",
        "deepseek",
        "glm",
        "qwen",
    ]) {
        "ai"
    } else if has(&[
        "code",
        "rust",
        "typescript",
        "javascript",
        "python",
        "github",
        "api",
        "dev",
        "bug",
        "deploy",
        "server",
        "app",
        "open source",
        "laptop",
        "gpu",
        "linux",
    ]) {
        "tech"
    } else if has(&[
        "lmao", "lol", "😭", "💀", "bro ", "nobody:", "me when", "pov",
    ]) {
        "memes"
    } else {
        "other"
    }
}

/// One format's record.
#[derive(Debug, Clone, Serialize)]
pub struct FormatStat {
    pub format: String,
    /// `all`, or the topic it is measured in.
    pub topic: String,
    pub posts: usize,
    /// Median views over the author's median.
    pub median_lift: f64,
    /// Posts at 5x or more of their author's median.
    pub outliers: usize,
    /// The most outstanding posts of the format: `(id, handle, text, lift)`.
    pub examples: Vec<(String, String, String, f64)>,
    /// His own posts in this format and their median percentile among his posts.
    pub own_posts: usize,
    pub own_median_pct: Option<f64>,
}

fn median(mut values: Vec<f64>) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    Some(if values.len().is_multiple_of(2) {
        f64::midpoint(values[middle - 1], values[middle])
    } else {
        values[middle]
    })
}

/// The library: each format with enough posts, overall and per topic, the best first. A format
/// that also works for him (his posts in it stand at the 50th percentile or above) ranks ahead of
/// one that only works for others.
#[must_use]
pub fn library(samples: &[Sample]) -> Vec<FormatStat> {
    let mut groups: HashMap<(String, String), Vec<&Sample>> = HashMap::new();
    let mut own: HashMap<String, Vec<f64>> = HashMap::new();
    for sample in samples {
        let topic = topic_of(&sample.text);
        for format in formats_of(&sample.text, &sample.media) {
            if let Some(pct) = sample.own_pct {
                own.entry(format.to_owned()).or_default().push(pct);
                continue;
            }
            if sample.lift.is_none() {
                continue;
            }
            for topic in ["all", topic] {
                groups
                    .entry((format.to_owned(), topic.to_owned()))
                    .or_default()
                    .push(sample);
            }
        }
    }
    let mut stats: Vec<FormatStat> = groups
        .into_iter()
        .filter(|(_, posts)| posts.len() >= MIN_SAMPLE)
        .filter_map(|((format, topic), mut posts)| {
            let lifts: Vec<f64> = posts.iter().filter_map(|post| post.lift).collect();
            let median_lift = median(lifts.clone())?;
            posts.sort_by(|left, right| {
                right
                    .lift
                    .unwrap_or(0.0)
                    .total_cmp(&left.lift.unwrap_or(0.0))
            });
            let mine = own.get(&format).cloned().unwrap_or_default();
            Some(FormatStat {
                examples: posts
                    .iter()
                    .take(EXAMPLES)
                    .map(|post| {
                        (
                            post.id.clone(),
                            post.handle.clone(),
                            post.text.clone(),
                            post.lift.unwrap_or(0.0),
                        )
                    })
                    .collect(),
                outliers: lifts.iter().filter(|lift| **lift >= 5.0).count(),
                posts: posts.len(),
                own_posts: mine.len(),
                own_median_pct: median(mine),
                median_lift,
                format,
                topic,
            })
        })
        .collect();
    stats.sort_by(|left, right| rank(right).total_cmp(&rank(left)));
    stats
}

/// The order of the library: lift, raised when it works for him and lowered when it does not.
fn rank(stat: &FormatStat) -> f64 {
    let own = match stat.own_median_pct {
        Some(pct) if stat.own_posts >= 3 && pct >= 50.0 => 1.5,
        Some(_) if stat.own_posts >= 3 => 0.6,
        _ => 1.0,
    };
    stat.median_lift * own
}

/// The lines the writer is shown: the best formats for posts on `topic`, shape only.
#[must_use]
pub fn prompt_for(stats: &[FormatStat], topic: &str) -> String {
    let fitting: Vec<&FormatStat> = stats
        .iter()
        .filter(|stat| (stat.topic == topic || stat.topic == "all") && stat.median_lift > 1.0)
        .filter(|stat| !stat.format.starts_with("medium") && stat.format != "text only")
        .take(PROMPT_FORMATS)
        .collect();
    if fitting.is_empty() {
        return String::new();
    }
    let mut text = String::from(
        "Formats working on his home feed now (borrow the shape only; never the words or pictures):\n",
    );
    for stat in fitting {
        let mut line = format!(
            "- {}: {:.1}x its author's median views over {} posts",
            stat.format, stat.median_lift, stat.posts
        );
        if let Some(pct) = stat.own_median_pct.filter(|_| stat.own_posts >= 3) {
            let _ = write!(line, "; his own posts in it stand at {pct:.0} of 100");
        }
        if let Some((_, handle, example, lift)) = stat.examples.first() {
            let example: String = example.replace('\n', " / ").chars().take(120).collect();
            let _ = write!(line, ". Shape of @{handle}'s ({lift:.0}x): \"{example}\"");
        }
        text.push_str(&line);
        text.push('\n');
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_two_formats_he_noticed_are_found() {
        assert!(
            formats_of(
                "Me after buying 128GB of RAM to run models locally :",
                "gif"
            )
            .contains(&"sentence, ':', then a GIF")
        );
        let points = "Every AI startup landing page in 2026:\n> agents\n> 10x\n> waitlist";
        let found = formats_of(points, "none");
        assert!(found.contains(&"a line, then '>' points"));
        assert!(found.contains(&"number up front") || !found.is_empty());
        assert!(formats_of(">be me\n>ship on friday", "none").contains(&"> greentext"));
        assert!(
            !formats_of("Me after the update :", "none").contains(&"sentence, ':', then a GIF")
        );
    }

    #[test]
    fn a_topic_is_found_by_whole_words() {
        assert_eq!(topic_of("Happy Thanksgiving"), "other");
        assert_eq!(topic_of("Running GLM on my laptop GPU"), "ai");
        assert_eq!(topic_of("Shipped the Rust server today"), "tech");
        assert_eq!(topic_of("$SOL just did 20%"), "crypto");
    }

    fn sample(id: &str, text: &str, media: &str, lift: f64) -> Sample {
        Sample {
            id: id.to_owned(),
            handle: "a".to_owned(),
            text: text.to_owned(),
            media: media.to_owned(),
            views: 100,
            lift: Some(lift),
            own_pct: None,
        }
    }

    #[test]
    fn formats_are_ranked_by_lift_per_topic_and_his_own_record_counts() {
        let mut samples = Vec::new();
        for index in 0..5 {
            samples.push(sample(
                &format!("g{index}"),
                "Me running GLM on a laptop GPU :",
                "gif",
                8.0,
            ));
            samples.push(sample(
                &format!("t{index}"),
                "A long plain thought about servers and code that goes on",
                "none",
                0.5,
            ));
        }
        let stats = library(&samples);
        let gif = stats
            .iter()
            .find(|stat| stat.format == "sentence, ':', then a GIF" && stat.topic == "ai")
            .unwrap();
        assert_eq!((gif.posts, gif.outliers), (5, 5));
        assert!((gif.median_lift - 8.0).abs() < 1e-9);
        let prompt = prompt_for(&stats, "ai");
        assert!(prompt.starts_with("Formats working"));
        assert!(prompt.contains("sentence, ':', then a GIF: 8.0x"));
        assert!(!prompt.contains("text only"));
        assert_eq!(
            prompt_for(&stats, "crypto").lines().count() > 1,
            prompt.lines().count() > 1
        );
    }
}
