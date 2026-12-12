//! What code can say about how he writes: the features of a post, its topic, the feature table of
//! the voice profile and the style defaults his data supports. No model is called here.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};

use super::checks::{Mode, is_emoji};

/// The topics a post of his is filed under.
pub const TOPICS: [&str; 6] = [
    "ai_tools",
    "modding_gaming",
    "viral",
    "dev_career",
    "build",
    "other",
];

/// Most characters a voice profile may have.
pub const PROFILE_CHARS: usize = 1_200;
/// Room for the feature table in it; the model's lines get the rest.
const TABLE_CHARS: usize = 640;
/// A group smaller than this says nothing: it is shown as a count only, and drives no default.
const MIN_GROUP: usize = 5;
/// A style claim about a kind of post (emoji, say) needs at least this many of his own posts of
/// that kind: with fewer, one outlier makes a "pattern".
pub const MIN_STYLE_POSTS: usize = 20;
/// Both groups of a comparison need this many posts before their views are set side by side.
const MIN_COMPARE: usize = 10;
/// Drafts he turned down with an emoji, at least this many and more than twice those he took,
/// override whatever his own posts seem to say.
const MIN_TURNED_DOWN: usize = 3;
/// His usage of a feature that makes it his style, not an accident.
const COMMON_SHARE: f64 = 0.2;
/// A majority this clear sets a default.
const MAJORITY: f64 = 0.7;
/// Posts of his at or above this percentile of their kind are the ones to learn from.
pub const TOP_PCT: f64 = 75.0;
/// A post that is neither top nor bottom: the "ordinary, for contrast" ones sit around this.
pub const MEDIAN_PCT: f64 = 50.0;

/// Keyword lists for the topics, in the order they win a tie.
const TOPIC_WORDS: [(&str, &[&str]); 5] = [
    (
        "build",
        &[
            "building",
            "i built",
            "my project",
            "side project",
            "asterick",
            "working on",
            "shipped",
            "launching",
            "my app",
        ],
    ),
    (
        "modding_gaming",
        &[
            "mod",
            "mods",
            "modding",
            "gta",
            "game",
            "games",
            "gaming",
            "skyrim",
            "minecraft",
            "steam",
            "roblox",
            "rockstar",
            "twitch",
            "fps",
            "npc",
            "npcs",
        ],
    ),
    (
        "ai_tools",
        &[
            "claude",
            "cursor",
            "gpt",
            "chatgpt",
            "openai",
            "anthropic",
            "gemini",
            "llm",
            "llms",
            "copilot",
            "codex",
            "agent",
            "agents",
            "ai",
            "model",
            "models",
            "glm",
            "mcp",
            "prompt",
            "vibe",
            "vibecoding",
        ],
    ),
    (
        "dev_career",
        &[
            "job",
            "jobs",
            "hiring",
            "intern",
            "resume",
            "interview",
            "developer",
            "developers",
            "engineer",
            "engineers",
            "career",
            "salary",
            "junior",
            "layoffs",
            "frontend",
            "backend",
            "devs",
            "cohort",
        ],
    ),
    (
        "viral",
        &[
            "viral",
            "trending",
            "doxxed",
            "influencer",
            "streamer",
            "tiktok",
            "meme",
            "just in",
            "breaking",
            "xqc",
            "elon",
        ],
    ),
];

/// One post, as code measures it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[allow(
    clippy::struct_excessive_bools,
    reason = "a flat record of yes/no measurements, stored as JSON"
)]
pub struct Features {
    pub emoji: u32,
    pub capital: bool,
    pub chars: u32,
    pub lines: u32,
    pub question: bool,
    pub first_person: bool,
    pub full_stop: bool,
    pub media: String,
}

#[must_use]
pub fn features(text: &str, media: Option<&str>) -> Features {
    let text = text.trim();
    // A reply starts with the handle of whoever it answers; the case that matters is after it.
    let body = text
        .split_whitespace()
        .skip_while(|word| word.starts_with('@'))
        .collect::<Vec<_>>()
        .join(" ");
    let first_letter = body.chars().find(|c| c.is_alphabetic());
    let lower = body.to_lowercase();
    let first_person = lower
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .any(|word| {
            matches!(
                word,
                "i" | "i'm" | "i'll" | "i've" | "im" | "ive" | "my" | "me" | "mine"
            )
        });
    Features {
        emoji: u32::try_from(text.chars().filter(|c| is_emoji(*c)).count()).unwrap_or(u32::MAX),
        capital: first_letter.is_some_and(char::is_uppercase),
        chars: u32::try_from(text.chars().count()).unwrap_or(u32::MAX),
        lines: u32::try_from(text.lines().filter(|line| !line.trim().is_empty()).count())
            .unwrap_or(u32::MAX),
        question: text.contains('?'),
        first_person,
        full_stop: text.ends_with('.'),
        media: media.unwrap_or("none").to_owned(),
    }
}

/// The topic whose keywords `text` uses most; `other` when none is used.
#[must_use]
pub fn topic_of(text: &str) -> &'static str {
    let words: Vec<String> = text
        .to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect();
    let padded = format!(" {} ", words.join(" "));
    let mut best = ("other", 0);
    for (topic, keywords) in TOPIC_WORDS {
        let hits = keywords
            .iter()
            .filter(|keyword| padded.contains(&format!(" {keyword} ")))
            .count();
        if hits > best.1 {
            best = (topic, hits);
        }
    }
    best.0
}

/// Where `value` stands among `population` as a percentage: ties count half.
#[must_use]
pub fn percentile<T: PartialOrd + Copy>(value: T, population: &[T]) -> f64 {
    if population.is_empty() {
        return 50.0;
    }
    let below = population.iter().filter(|&&other| other < value).count();
    let same = population.iter().filter(|&&other| other == value).count();
    #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
    let share = (below as f64 + same as f64 / 2.0) / population.len() as f64;
    share * 100.0
}

/// A short stable fingerprint of a prompt, so two drafts can be told apart by what they read.
#[must_use]
pub fn hash(prompt: &str) -> String {
    // FNV-1a: no dependency, and a few bytes are enough to compare two prompts.
    let mut state: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in prompt.bytes() {
        state ^= u64::from(byte);
        state = state.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{state:016x}")
}

/// Shared words over the words of the shorter text: how near two lines are to saying the same.
#[must_use]
pub fn overlap(left: &[String], right: &[String]) -> f64 {
    let shorter = left.len().min(right.len());
    if shorter == 0 {
        return 0.0;
    }
    let shared = left.iter().filter(|word| right.contains(word)).count();
    #[allow(clippy::cast_precision_loss, reason = "a line has a few dozen words")]
    {
        shared as f64 / shorter as f64
    }
}

/// What the feature table and the style defaults read: one hand-written post.
#[derive(Debug, Clone)]
pub struct Sample {
    pub kind: String,
    pub views: Option<i64>,
    pub pct: Option<f64>,
    pub features: Features,
}

/// A default his data supports, as a house-rule row waiting for the eval gate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Derived {
    pub check_key: &'static str,
    pub scope_kind: String,
    pub mode: Mode,
    pub text: String,
}

fn kind_name(kind: &str) -> &'static str {
    match kind {
        "reply" => "replies",
        "quote" => "quotes",
        _ => "originals",
    }
}

fn median(values: &[i64]) -> Option<i64> {
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    sorted.get(sorted.len() / 2).copied()
}

fn of_kind<'a>(samples: &'a [Sample], kind: &str) -> Vec<&'a Sample> {
    samples
        .iter()
        .filter(|sample| sample.kind == kind)
        .collect()
}

fn views(group: &[&Sample]) -> Vec<i64> {
    group.iter().filter_map(|sample| sample.views).collect()
}

/// How he decided on drafts that had an emoji in them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct EmojiVerdicts {
    pub took: usize,
    pub turned_down: usize,
}

impl EmojiVerdicts {
    /// He turned such drafts down often and took few: what he says beats what his posts show.
    #[must_use]
    pub fn overrule(self) -> bool {
        self.turned_down >= MIN_TURNED_DOWN && self.turned_down > self.took * 2
    }
}

/// The style defaults his posts support. A default relaxes a rule on data alone, except that
/// drafts he keeps turning down for an emoji put the ban back: his decisions beat his old posts.
#[must_use]
pub fn derive(samples: &[Sample], verdicts: EmojiVerdicts) -> Vec<Derived> {
    let mut derived = Vec::new();
    for kind in ["original", "quote", "reply"] {
        if verdicts.overrule() {
            derived.push(Derived {
                check_key: "emoji",
                scope_kind: kind.to_owned(),
                mode: Mode::Block,
                text: format!(
                    "no emoji in {}: he turned down {} drafts with one and took {}",
                    kind_name(kind),
                    verdicts.turned_down,
                    verdicts.took
                ),
            });
        }
        let group = of_kind(samples, kind);
        if group.len() < MIN_GROUP {
            continue;
        }
        let total = group.len();
        let with: Vec<&Sample> = group
            .iter()
            .copied()
            .filter(|sample| sample.features.emoji > 0)
            .collect();
        let without: Vec<&Sample> = group
            .iter()
            .copied()
            .filter(|sample| sample.features.emoji == 0)
            .collect();
        let top_with = with
            .iter()
            .filter(|sample| sample.pct.is_some_and(|pct| pct >= TOP_PCT))
            .count();
        #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
        let share = with.len() as f64 / total as f64;
        let enough = total >= MIN_STYLE_POSTS && with.len() >= MIN_GROUP;
        let not_worse = match (median(&views(&with)), median(&views(&without))) {
            (Some(with), Some(without)) => with >= without,
            _ => false,
        };
        if verdicts.overrule() || !enough {
            // Either he has said no, or there are too few posts to say anything.
        } else if (share >= COMMON_SHARE || top_with >= 2) && not_worse {
            derived.push(Derived {
                check_key: "emoji",
                scope_kind: kind.to_owned(),
                mode: Mode::Off,
                text: format!(
                    "emoji are fine in {}, at most 2 ({} of {total} use one)",
                    kind_name(kind),
                    with.len()
                ),
            });
        } else {
            derived.push(Derived {
                check_key: "emoji",
                scope_kind: kind.to_owned(),
                mode: Mode::Warn,
                text: format!(
                    "emoji in {} show no gain: use them rarely ({} of {total} use one)",
                    kind_name(kind),
                    with.len()
                ),
            });
        }
        let capital = group
            .iter()
            .filter(|sample| sample.features.capital)
            .count();
        #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
        let capital_share = capital as f64 / total as f64;
        let key = if capital_share >= MAJORITY {
            Some(("case_capital", "start with a capital", capital))
        } else if 1.0 - capital_share >= MAJORITY {
            Some(("case_lower", "start in lowercase", total - capital))
        } else {
            None
        };
        if let Some((check_key, what, count)) = key {
            derived.push(Derived {
                check_key,
                scope_kind: kind.to_owned(),
                mode: Mode::Warn,
                text: format!("{} {what} ({count} of {total})", kind_name(kind)),
            });
        }
    }
    derived
}

/// The first part of a voice profile: plain counts from his posts, groups under five left out.
#[must_use]
pub fn feature_table(samples: &[Sample]) -> String {
    let mut table = String::new();
    for kind in ["original", "quote", "reply"] {
        let group = of_kind(samples, kind);
        let total = group.len();
        if total < MIN_GROUP {
            continue;
        }
        let count = |test: fn(&Features) -> bool| {
            group.iter().filter(|sample| test(&sample.features)).count()
        };
        let all_views = views(&group);
        let mut line = format!("His {} ({total} posts", kind_name(kind));
        if let Some(median) = median(&all_views) {
            let _ = write!(line, ", median {median} views");
        }
        let _ = write!(
            line,
            "): capital start {}/{total}; emoji {}/{total}",
            count(|f| f.capital),
            count(|f| f.emoji > 0),
        );
        let (with, without): (Vec<&Sample>, Vec<&Sample>) = group
            .iter()
            .copied()
            .partition(|sample| sample.features.emoji > 0);
        if with.len() >= MIN_COMPARE
            && without.len() >= MIN_COMPARE
            && let (Some(with), Some(without)) = (median(&views(&with)), median(&views(&without)))
        {
            let _ = write!(line, " (median {with} views with, {without} without)");
        }
        let _ = write!(
            line,
            "; 80 characters or fewer {}/{total}; first person {}/{total}; line break {}/{total}; \
             ends with a full stop {}/{total}",
            count(|f| f.chars <= 80),
            count(|f| f.first_person),
            count(|f| f.lines > 1),
            count(|f| f.full_stop),
        );
        let mut lengths: Vec<u32> = group.iter().map(|sample| sample.features.chars).collect();
        lengths.sort_unstable();
        if let (Some(low), Some(high)) = (
            lengths.get(total / 4),
            lengths.get((total * 3 / 4).min(total - 1)),
        ) {
            let _ = write!(line, "; usual length {low}-{high} characters");
        }
        line.push('\n');
        table.push_str(&line);
    }
    clip_whole_lines(&table, TABLE_CHARS)
}

/// `text` cut to `limit` characters at a line end, so no line is left half written.
fn clip_whole_lines(text: &str, limit: usize) -> String {
    let mut out = String::new();
    for line in text.lines() {
        if out.chars().count() + line.chars().count() + 1 > limit {
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// A line saying how long his posts of `kind` usually are, from the middle half of them.
#[must_use]
pub fn length_line(samples: &[Sample], kind: &str) -> Option<String> {
    let group = of_kind(samples, kind);
    if group.len() < MIN_GROUP {
        return None;
    }
    let mut lengths: Vec<u32> = group.iter().map(|sample| sample.features.chars).collect();
    lengths.sort_unstable();
    let total = lengths.len();
    let (low, high) = (lengths[total / 4], lengths[(total * 3 / 4).min(total - 1)]);
    Some(format!(
        "Length: his {} run {low} to {high} characters; aim for the short end, and never pad.",
        kind_name(kind)
    ))
}

/// Whether a described habit says the opposite of what his numbers count. A model that
/// contradicts them is wrong, so the line is dropped.
#[must_use]
pub fn contradicts(line: &str, samples: &[Sample]) -> bool {
    let lower = line.to_lowercase();
    let share = |test: fn(&Features) -> bool| {
        if samples.is_empty() {
            return 0.5;
        }
        #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
        {
            samples.iter().filter(|s| test(&s.features)).count() as f64 / samples.len() as f64
        }
    };
    let says = |phrases: &[&str]| phrases.iter().any(|phrase| lower.contains(phrase));
    let capital = share(|f| f.capital);
    let emoji = share(|f| f.emoji > 0);
    let stop = share(|f| f.full_stop);
    (capital >= MAJORITY
        && says(&[
            "without a capital",
            "no capital",
            "lowercase",
            "not capital",
        ]))
        || (capital <= 1.0 - MAJORITY
            && says(&["starts with a capital", "capitalised", "capitalized"]))
        // Views follow from many things; a handful of posts cannot show that a feature drives them.
        || (says(&["emoji"])
            && says(&[
                "correlat", "drive", "boost", "higher view", "more view", "better view",
                "perform better", "do better", "more reach",
            ]))
        || (emoji < 0.15 && says(&["emoji"]) && !says(&["no emoji", "without emoji", "rarely"]))
        || (emoji >= COMMON_SHARE && says(&["no emoji", "never uses emoji", "without emoji"]))
        || (stop < 0.2 && says(&["ends with a full stop", "ends with a period"]))
}

/// A profile from its table and the model's lines, never over [`PROFILE_CHARS`]. The model's
/// lines are dropped from the end first; the table is already bounded.
#[must_use]
pub fn compose_profile(table: &str, lines: &[String]) -> String {
    let mut profile = String::from(table);
    for line in lines {
        let next = ["- ", line.trim(), "\n"].concat();
        if profile.chars().count() + next.chars().count() > PROFILE_CHARS {
            break;
        }
        profile.push_str(&next);
    }
    profile.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(kind: &str, views: i64, pct: f64, text: &str) -> Sample {
        Sample {
            kind: kind.into(),
            views: Some(views),
            pct: Some(pct),
            features: features(text, None),
        }
    }

    #[test]
    fn features_read_the_post_not_the_handle_it_answers() {
        let f = features("@sama Is it possible?\nI think so.", None);
        assert!(f.capital && f.question && f.first_person && f.full_stop);
        assert_eq!((f.lines, f.emoji), (2, 0));
        assert!(!features("google dropped a banger", None).capital);
        assert_eq!(features("Google dropped a banger 🔥", None).emoji, 1);
    }

    #[test]
    fn a_topic_is_the_list_a_post_uses_most() {
        assert_eq!(
            topic_of("Claude playing gta 6 before gta 6 on pc"),
            "modding_gaming"
        );
        assert_eq!(topic_of("cursor and claude code"), "ai_tools");
        assert_eq!(topic_of("lunch was good"), "other");
        // A word inside another word is not a hit.
        assert_eq!(topic_of("a modest proposal"), "other");
    }

    #[test]
    fn percentile_counts_ties_as_half() {
        assert!((percentile(5, &[1, 5, 9]) - 50.0).abs() < 1e-9);
        assert!((percentile(9, &[1, 5, 9]) - 83.333).abs() < 0.01);
        assert!((percentile(1, &[]) - 50.0).abs() < 1e-9);
    }

    #[test]
    fn his_emoji_and_capitals_set_defaults_and_small_groups_set_none() {
        let mut samples = Vec::new();
        for i in 0..10 {
            samples.push(sample("original", 300 + i, 90.0, "Nice one 🔥"));
        }
        for i in 0..14 {
            samples.push(sample("original", 30 + i, 40.0, "Plain post"));
        }
        // Four replies: too few for any default.
        for _ in 0..4 {
            samples.push(sample("reply", 50, 50.0, "Real 💀"));
        }
        let derived = derive(&samples, EmojiVerdicts::default());
        let find = |key: &str, kind: &str| {
            derived
                .iter()
                .find(|row| row.check_key == key && row.scope_kind == kind)
        };
        assert_eq!(
            find("emoji", "original").map(|row| row.mode),
            Some(Mode::Off)
        );
        assert_eq!(
            find("case_capital", "original").map(|row| row.mode),
            Some(Mode::Warn)
        );
        assert!(find("emoji", "reply").is_none());
        assert!(derived.iter().all(|row| row.mode != Mode::Block));
    }

    #[test]
    fn emoji_that_do_no_better_only_warn() {
        let mut samples = Vec::new();
        for _ in 0..8 {
            samples.push(sample("reply", 40, 40.0, "Real 💀"));
        }
        for _ in 0..14 {
            samples.push(sample("reply", 90, 60.0, "real"));
        }
        let derived = derive(&samples, EmojiVerdicts::default());
        let emoji = derived.iter().find(|row| row.check_key == "emoji").unwrap();
        assert_eq!(emoji.mode, Mode::Warn);
    }

    #[test]
    fn a_handful_of_posts_with_an_emoji_set_no_style_claim() {
        // Eight of nineteen posts have an emoji and did well: still too few posts to say so.
        let mut samples: Vec<Sample> = (0..8)
            .map(|_| sample("original", 500, 90.0, "Nice one 🔥"))
            .collect();
        samples.extend((0..11).map(|_| sample("original", 30, 40.0, "Plain post")));
        assert!(
            derive(&samples, EmojiVerdicts::default())
                .iter()
                .all(|row| row.check_key != "emoji")
        );
        assert!(!feature_table(&samples).contains("with,"));
    }

    #[test]
    fn drafts_he_keeps_turning_down_for_an_emoji_beat_what_his_posts_show() {
        let mut samples: Vec<Sample> = (0..10)
            .map(|_| sample("original", 300, 90.0, "Nice one 🔥"))
            .collect();
        samples.extend((0..14).map(|_| sample("original", 30, 40.0, "Plain post")));
        let verdicts = EmojiVerdicts {
            took: 0,
            turned_down: 4,
        };
        assert!(verdicts.overrule());
        let derived = derive(&samples, verdicts);
        let emoji: Vec<&Derived> = derived
            .iter()
            .filter(|row| row.check_key == "emoji" && row.scope_kind == "original")
            .collect();
        assert_eq!(emoji.len(), 1);
        assert_eq!(emoji[0].mode, Mode::Block);
        assert!(
            !EmojiVerdicts {
                took: 3,
                turned_down: 4
            }
            .overrule()
        );
    }

    #[test]
    fn a_line_claiming_emoji_drive_views_is_dropped() {
        let samples: Vec<Sample> = (0..8)
            .map(|_| sample("original", 100, 50.0, "Nice one 🔥"))
            .collect();
        assert!(contradicts(
            "emoji heavily correlate with higher views",
            &samples
        ));
        assert!(!contradicts("uses an emoji now and then", &samples));
    }

    #[test]
    fn the_profile_stays_inside_its_bound() {
        let samples: Vec<Sample> = (0..8)
            .map(|i| sample("original", 10 * i, 50.0, "Some post here"))
            .collect();
        let table = feature_table(&samples);
        assert!(table.contains("capital start 8/8"));
        assert!(table.chars().count() <= TABLE_CHARS);
        let lines: Vec<String> = (0..20)
            .map(|i| format!("line {i}: {}", "x".repeat(90)))
            .collect();
        let profile = compose_profile(&table, &lines);
        assert!(profile.chars().count() <= PROFILE_CHARS);
        assert!(profile.contains("line 0"));
    }
}
