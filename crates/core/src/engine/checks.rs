//! Deterministic checks a draft must pass before any model reviews it.

use super::spelling;

/// X's limit for accounts without Premium.
pub const MAX_CHARS: usize = 280;
/// Most emoji a post may carry when emoji are allowed at all.
pub const MAX_EMOJI: usize = 2;

/// What a style default does to a draft that breaks it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// The default is not enforced.
    Off,
    /// Noted, never a reason to drop a draft.
    Warn,
    /// The draft is rejected.
    Block,
}

impl Mode {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Warn => "warn",
            Self::Block => "block",
        }
    }

    #[must_use]
    pub fn parse(mode: &str) -> Option<Self> {
        [Self::Off, Self::Warn, Self::Block]
            .into_iter()
            .find(|candidate| candidate.as_str() == mode)
    }
}

/// The style defaults that are his to set, read from the `house` rules. The fixed safety rules
/// are not here: data never changes them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Style {
    pub emoji: Mode,
    /// How the first letter must look, when the default is enforced: `Some(true)` is a capital.
    pub capital: Option<(Mode, bool)>,
}

impl Style {
    /// The defaults until his own posts say otherwise: no emoji at all.
    pub const STRICT: Self = Self {
        emoji: Mode::Block,
        capital: None,
    };
}

/// Phrases that mark generic, motivational or machine-written posts. Matched case-insensitively.
const BANNED: &[&str] = &[
    "here's the truth",
    "here is the truth",
    "nobody cares",
    "everyone thinks",
    "game changer",
    "game-changer",
    "let that sink in",
    "in today's world",
    "the future of",
    "it's not about",
    "unpopular opinion",
    "hot take:",
    "a thread",
    "🧵",
    "like and retweet",
    "follow for more",
    "delve",
    "revolutionize",
    "revolutionise",
    "unlock",
    "elevate",
    "harness the power",
    "buckle up",
    "personal brand",
    "the catch?",
    "here is a",
    "nope",
];

/// Phrases that beg for engagement. Strangers mute these, so they are a hard gate in code.
const BAIT: &[&str] = &[
    "agree?",
    "thoughts?",
    "who else",
    "rt if",
    "like if",
    "follow for",
    "drop a comment",
    "drop a like",
    "comment below",
];

/// Self-promotion no autopilot post may carry: asking for follows or messages, sending people to
/// his portfolio or offering work. Matched case-insensitively.
const SELF_PROMO: &[&str] = &[
    "follow me",
    "dm me",
    "dms are open",
    "dms open",
    "send me your",
    "send me a link",
    "my portfolio",
    "my website",
    "my site",
    "link in bio",
    "hire me",
    "check out my",
];

/// The self-promotion phrases that are fine as the gloss of one of his projects: "Portfolio (my
/// site)" says what Portfolio is; "check out my site" is still promotion.
const GLOSS_PROMO: &[&str] = &["my portfolio", "my website", "my site"];

/// Speakers a "Name: …" line may use without the source naming them: the author and groups he
/// can joke about. Anyone else must appear in the source; invented quotes are misinformation.
const SELF_AND_GROUPS: &[&str] = &[
    "me",
    "my",
    "i",
    "devs",
    "developers",
    "engineers",
    "everyone",
    "nobody",
    "people",
    "users",
    "founders",
    "recruiters",
    "interns",
    "juniors",
    "seniors",
    "managers",
    "startups",
    "frontend",
    "backend",
    "vibe",
    "coders",
    "twitter",
    "x",
    "linkedin",
    "hr",
    "pm",
    "pms",
    "students",
];

/// Numbers developers use as words, not claims: status codes and the like.
const DEV_NUMBERS: &[&str] = &[
    "200",
    "404",
    "500",
    "502",
    "503",
    "418",
    "127.0.0.1",
    "10x",
    "100x",
];

/// Claims of record a post may only repeat, never make up.
const SUPERLATIVES: &[&str] = &[
    "most",
    "first",
    "biggest",
    "largest",
    "ever",
    "in history",
    "never before",
    "fastest",
];

/// Openers of lecture-style advice posts.
const ADVICE_OPENERS: &[&str] = &[
    "stop ",
    "start ",
    "remember ",
    "always ",
    "never ",
    "don't ",
    "dont ",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rejection {
    Empty,
    TooLong(usize),
    Banned(&'static str),
    Bait(&'static str),
    Hashtag,
    Emoji,
    TooManyEmoji(usize),
    Case,
    Link,
    Advice,
    NoSpecifics,
    UnsupportedNumber(String),
    UnsourcedSpeaker(String),
    UnsourcedSuperlative(&'static str),
    RestatedPunchline,
    /// The first line points at something only the source names.
    UnnamedSubject(String),
    SelfPromo(&'static str),
    /// A " / " standing in for a line break.
    SlashBreak,
    Typo(String),
    MisspeltName(String),
}

impl std::fmt::Display for Rejection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty => f.write_str("empty"),
            Self::TooLong(length) => write!(f, "{length} characters, limit {MAX_CHARS}"),
            Self::Banned(phrase) => write!(f, "uses the cliché \"{phrase}\""),
            Self::Bait(phrase) => write!(f, "begs for engagement with \"{phrase}\""),
            Self::Hashtag => f.write_str("has a hashtag"),
            Self::Emoji => f.write_str("has an emoji"),
            Self::TooManyEmoji(count) => write!(f, "has {count} emoji, at most {MAX_EMOJI}"),
            Self::Case => f.write_str("does not start the way his posts do"),
            Self::Link => f.write_str("has a link (links go in a reply)"),
            Self::Advice => f.write_str("reads as a generic advice post"),
            Self::NoSpecifics => f.write_str("uses no concrete detail from the source"),
            Self::UnsupportedNumber(number) => write!(f, "number {number} is not in the source"),
            Self::UnsourcedSuperlative(word) => {
                write!(f, "claims \"{word}\", which the source does not")
            }
            Self::RestatedPunchline => f.write_str("the last line restates the first"),
            Self::UnnamedSubject(words) => write!(
                f,
                "starts with \"{words}\", which only the source explains: name the product, company or person in the first line"
            ),
            Self::SelfPromo(phrase) => write!(f, "self-promotion (\"{phrase}\")"),
            Self::SlashBreak => {
                f.write_str("has \" / \" where a line break belongs: use real line breaks")
            }
            Self::Typo(typo) => write!(f, "spelling: {typo}"),
            Self::MisspeltName(name) => write!(f, "spelling of a name or handle: {name}"),
            Self::UnsourcedSpeaker(name) => {
                write!(
                    f,
                    "puts words in the mouth of {name}, who is not in the source"
                )
            }
        }
    }
}

/// Checks `text` against the house rules. `specifics` are the phrases the writer claims to
/// have taken from `source`; at least one must really appear in both.
/// `profile` holds true facts about the author: their numbers and names may appear too, but the
/// post must still use a detail from `source`.
pub fn check(
    text: &str,
    specifics: &[String],
    source: &str,
    profile: &str,
    style: &Style,
) -> Result<(), Rejection> {
    check_for(text, specifics, (source, profile), style, &[])
}

/// [`check`] for a post about his projects: `projects` are their names, so "Portfolio (my site)"
/// is a gloss, not promotion.
pub fn check_for(
    text: &str,
    specifics: &[String],
    (source, profile): (&str, &str),
    style: &Style,
    projects: &[&str],
) -> Result<(), Rejection> {
    check_style_for(text, *style, projects)?;
    check_names(text, &[source, profile].join("\n"))?;
    let trimmed = text.trim();
    let source = normalise(source);
    let known = [source.as_str(), &normalise(profile)].join(" ");
    let post = normalise(trimmed);
    let quoted = specifics
        .iter()
        .map(|phrase| normalise(phrase))
        .any(|phrase| {
            phrase.chars().count() >= 3 && source.contains(&phrase) && post.contains(&phrase)
        });
    if !quoted && !shares_detail(&post, &source) {
        return Err(Rejection::NoSpecifics);
    }
    // "local-first" is what kind of software it is, not a claim of being first; "at most" and
    // "at first" claim no record either.
    let claimed = post
        .replace("local-first", "local")
        .replace("local first", "local")
        .replace("at most", "at")
        .replace("at first", "at");
    if let Some(word) = SUPERLATIVES
        .iter()
        .copied()
        .find(|word| has_phrase(&claimed, word) && !has_phrase(&source, word))
    {
        return Err(Rejection::UnsourcedSuperlative(word));
    }
    if let Some(name) = unsourced_speaker(&post, &known) {
        return Err(Rejection::UnsourcedSpeaker(name));
    }
    if let Some(number) = numbers(trimmed)
        .find(|number| !known.contains(number.as_str()) && !DEV_NUMBERS.contains(&number.as_str()))
    {
        return Err(Rejection::UnsupportedNumber(number));
    }
    Ok(())
}

/// The house rules that apply to every post and reply, without the source-grounding checks: the
/// fixed ones, then his style defaults.
pub fn check_style(text: &str, style: &Style) -> Result<(), Rejection> {
    check_style_for(text, *style, &[])
}

fn check_style_for(text: &str, style: Style, projects: &[&str]) -> Result<(), Rejection> {
    check_fixed_for(text, projects)?;
    let trimmed = text.trim();
    let emoji = trimmed.chars().filter(|c| is_emoji(*c)).count();
    match style.emoji {
        Mode::Block if emoji > 0 => return Err(Rejection::Emoji),
        Mode::Off | Mode::Warn if emoji > MAX_EMOJI => {
            return Err(Rejection::TooManyEmoji(emoji));
        }
        _ => {}
    }
    if let Some((Mode::Block, capital)) = style.capital
        && let Some(first) = trimmed
            .split_whitespace()
            .find(|word| !word.starts_with('@'))
            .and_then(|word| word.chars().find(|c| c.is_alphabetic()))
        && first.is_uppercase() != capital
    {
        return Err(Rejection::Case);
    }
    Ok(())
}

/// The rules that protect the account and the reader. Data never changes them: no bait, no
/// cliché, no link or hashtag in the body, 280 characters, no advice lecture.
pub fn check_fixed(text: &str) -> Result<(), Rejection> {
    check_fixed_for(text, &[])
}

/// [`check_fixed`] for a post that may name his projects: "my site" beside a project's name is
/// what that project is.
pub fn check_fixed_for(text: &str, projects: &[&str]) -> Result<(), Rejection> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(Rejection::Empty);
    }
    let length = trimmed.chars().count();
    if length > MAX_CHARS {
        return Err(Rejection::TooLong(length));
    }
    let lower = trimmed.to_lowercase();
    if let Some(phrase) = BANNED.iter().find(|phrase| lower.contains(*phrase)) {
        return Err(Rejection::Banned(phrase));
    }
    if let Some(phrase) = BAIT.iter().find(|phrase| lower.contains(*phrase)) {
        return Err(Rejection::Bait(phrase));
    }
    if has_hashtag(trimmed) {
        return Err(Rejection::Hashtag);
    }
    if lower.contains("http://") || lower.contains("https://") || lower.contains("www.") {
        return Err(Rejection::Link);
    }
    if let Some(phrase) = SELF_PROMO.iter().find(|phrase| {
        lower.match_indices(*phrase).any(|(at, _)| {
            !(GLOSS_PROMO.contains(phrase) && glosses_a_project(&lower, at, phrase, projects))
        })
    }) {
        return Err(Rejection::SelfPromo(phrase));
    }
    if lower.split_whitespace().any(|word| {
        let word = word.trim_matches(|c: char| !c.is_alphanumeric());
        word.contains("vishu") && word.contains('.')
    }) {
        return Err(Rejection::SelfPromo("his portfolio address"));
    }
    if is_advice(&lower) {
        return Err(Rejection::Advice);
    }
    if restates_setup(&lower) {
        return Err(Rejection::RestatedPunchline);
    }
    if !trimmed.contains('\n') && trimmed.contains(" / ") {
        return Err(Rejection::SlashBreak);
    }
    if let Some(typo) = spelling::typo(trimmed) {
        return Err(Rejection::Typo(typo));
    }

    Ok(())
}

/// Words that point back at something named elsewhere, when they open a post.
const REFERENCES: &[&str] = &[
    "the", "this", "that", "these", "those", "they", "it", "its", "their", "he", "she",
];

/// A post of his own about a source starts by saying what it is about: a stranger will not open
/// the link. "the agent tests its cluster..." or "they shipped it" refer to something only the
/// source names. A reference followed by a name ("The Kubernetes team") is fine.
pub fn check_subject(text: &str) -> Result<(), Rejection> {
    let mut words = text.split_whitespace();
    let first = words.next().map(|word| {
        word.trim_matches(|c: char| !c.is_alphanumeric())
            .to_lowercase()
    });
    let Some(first) = first.filter(|word| REFERENCES.contains(&word.as_str())) else {
        return Ok(());
    };
    let Some(second) = words.next() else {
        return Err(Rejection::UnnamedSubject(first));
    };
    let named = second.chars().next().is_some_and(char::is_uppercase)
        || second.chars().any(|c| c.is_ascii_digit());
    if named {
        Ok(())
    } else {
        let second = second.trim_matches(|c: char| !c.is_alphanumeric());
        Err(Rejection::UnnamedSubject(format!("{first} {second}")))
    }
}

/// A name or handle spelt differently from the source or his own names. `known` is the text the
/// names come from: the source, plus the profile for a post.
pub fn check_names(text: &str, known: &str) -> Result<(), Rejection> {
    match spelling::misspelt_name(text, known) {
        Some(name) => Err(Rejection::MisspeltName(name)),
        None => Ok(()),
    }
}

/// A "Name: …" speaker who is neither in the source nor the author or a group.
fn unsourced_speaker(post: &str, source: &str) -> Option<String> {
    post.lines()
        .filter_map(|line| line.split_once(':').map(|(speaker, _)| speaker.trim()))
        .filter(|speaker| !speaker.is_empty() && speaker.split_whitespace().count() <= 6)
        .find(|speaker| {
            let words: Vec<&str> = words(speaker);
            let about_self_or_group = words.iter().any(|word| SELF_AND_GROUPS.contains(word));
            let in_source = words
                .iter()
                .filter(|word| word.chars().count() >= 3)
                .any(|word| has_phrase(source, word));
            !about_self_or_group && !in_source
        })
        .map(str::to_owned)
}

/// Whether the phrase at `at` sits right beside a project's name: "Portfolio (my site)",
/// "Portfolio, my site", "Portfolio is my site", "my site, Portfolio".
fn glosses_a_project(lower: &str, at: usize, phrase: &str, projects: &[&str]) -> bool {
    let before = lower[..at].trim_end_matches([' ', '(', ',']);
    let before = before.strip_suffix(" is").unwrap_or(before);
    let after = lower[at + phrase.len()..].trim_start_matches([' ', ')', ',']);
    let word_edge = |c: Option<char>| !c.is_some_and(char::is_alphanumeric);
    projects
        .iter()
        .map(|name| name.trim().to_lowercase())
        .filter(|name| !name.is_empty())
        .any(|name| {
            before
                .strip_suffix(name.as_str())
                .is_some_and(|rest| word_edge(rest.chars().next_back()))
                || after
                    .strip_prefix(name.as_str())
                    .is_some_and(|rest| word_edge(rest.chars().next()))
        })
}

fn has_phrase(text: &str, phrase: &str) -> bool {
    format!(" {} ", words(text).join(" ")).contains(&format!(" {phrase} "))
}

/// The post repeats a number from the source, two long source words or three consecutive source
/// words, so it is about
/// this story even when the writer misquoted its own `specifics`.
fn shares_detail(post: &str, source: &str) -> bool {
    let source_words = format!(" {} ", words(source).join(" "));
    let post_words = words(post);
    if post_words
        .iter()
        .any(|word| headline_terms(source).contains(word))
    {
        return true;
    }
    numbers(post).any(|number| source.contains(number.as_str()))
        || counted(post).any(|count| source.contains(count.as_str()))
        || post_words.windows(2).any(|pair| {
            pair.iter().all(|word| word.chars().count() > 3)
                && source_words.contains(&format!(" {} ", pair.join(" ")))
        })
        || post_words.windows(3).any(|window| {
            window.iter().any(|word| word.chars().count() > 3)
                && source_words.contains(&format!(" {} ", window.join(" ")))
        })
}

/// Distinctive words of the story's headlines ("gemini", "tutor", "grok"): a short setup that
/// names one is about the story even with no longer phrase in common.
fn headline_terms(source: &str) -> Vec<&str> {
    // `source` is normalised, so headlines are found by their label rather than by line.
    source
        .split("headline:")
        .skip(1)
        .map(|rest| rest.split(" url:").next().unwrap_or(rest))
        .flat_map(words)
        .filter(|word| word.chars().count() >= 5 && !COMMON.contains(word))
        .collect()
}

/// Long words too common to identify a story.
const COMMON: &[&str] = &[
    "about",
    "after",
    "their",
    "there",
    "these",
    "which",
    "while",
    "would",
    "could",
    "should",
    "first",
    "using",
    "users",
    "people",
    "today",
    "every",
    "being",
    "other",
    "where",
    "still",
    "launches",
    "launch",
    "announces",
    "update",
    "updates",
    "release",
    "releases",
    "feature",
    "features",
    "working",
    "posted",
    "brief",
    "daily",
    "breaking",
];

fn words(text: &str) -> Vec<&str> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '.' || c == '\''))
        .map(|word| word.trim_matches('.'))
        .filter(|word| !word.is_empty())
        .collect()
}

/// The last line shares more than half its content words with the first: it explains the joke.
fn restates_setup(lower: &str) -> bool {
    let lines: Vec<&str> = lower
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    let (Some(first), Some(last)) = (lines.first(), lines.last()) else {
        return false;
    };
    if lines.len() < 2 {
        return false;
    }
    let content = |line: &str| -> Vec<String> {
        words(line)
            .into_iter()
            .filter(|word| word.chars().count() > 3)
            .map(str::to_owned)
            .collect()
    };
    let (first, last) = (content(first), content(last));
    let shared = last.iter().filter(|word| first.contains(word)).count();
    !last.is_empty() && shared * 2 > last.len()
}

fn has_hashtag(text: &str) -> bool {
    text.match_indices('#').any(|(index, _)| {
        text[index + 1..]
            .chars()
            .next()
            .is_some_and(char::is_alphanumeric)
    })
}

/// Long dashes, which read as machine-written: em, en, the horizontal bar and the figure dash.
const LONG_DASHES: [char; 4] = ['\u{2014}', '\u{2013}', '\u{2015}', '\u{2012}'];

/// A reply as he would type it: narrow and no-break spaces become spaces, the no-break hyphen a
/// hyphen, curly quotes straight, and the first letter a capital, as most of his replies start.
/// A long dash is refused rather than guessed at.
///
/// # Errors
/// The text has a long dash.
pub fn plain_typography(text: &str) -> Result<String, String> {
    if text.contains(LONG_DASHES) {
        return Err("it has a long dash".to_owned());
    }
    let plain: String = text
        .chars()
        .map(|c| match c {
            '\u{202F}' | '\u{00A0}' | '\u{2009}' | '\u{2007}' => ' ',
            '\u{2011}' | '\u{2010}' => '-',
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201C}' | '\u{201D}' => '"',
            other => other,
        })
        .collect();
    let plain = plain.trim();
    // "iPhone" and "macOS" keep their shape; a plain lowercase opening word gets its capital.
    let first_word = plain.split_whitespace().next().unwrap_or_default();
    if first_word.chars().any(char::is_uppercase) {
        return Ok(plain.to_owned());
    }
    let mut chars = plain.chars();
    Ok(chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    }))
}

#[must_use]
pub fn is_emoji(c: char) -> bool {
    matches!(u32::from(c), 0x1F300..=0x1FAFF | 0x2600..=0x27BF | 0x1F000..=0x1F2FF)
}

fn is_advice(lower: &str) -> bool {
    let words = lower.split_whitespace().count().max(1);
    let second_person = lower
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| matches!(*word, "you" | "your" | "you're" | "yourself"))
        .count();
    ADVICE_OPENERS
        .iter()
        .any(|opener| lower.starts_with(opener))
        || second_person * 8 >= words
}

/// Multi-digit numbers, decimals and percentages. Single digits are allowed without a source:
/// "2 lines", "1 job" are phrasing, not claims.
fn numbers(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.' || c == ','))
        .map(|token| token.trim_matches(|c| c == '.' || c == ','))
        .filter(|token| token.chars().filter(char::is_ascii_digit).count() >= 2)
        .map(str::to_owned)
}

/// Small counts as the post says them: "2 slots", and ranges like "2-3". `numbers` needs two
/// digits, so these are only a detail when the source says them the same way.
fn counted(post: &str) -> impl Iterator<Item = String> + '_ {
    let tokens: Vec<&str> = post
        .split_whitespace()
        .map(|token| token.trim_matches(|c: char| !c.is_alphanumeric() && c != '-'))
        .collect();
    let mut found = Vec::new();
    for (index, token) in tokens.iter().enumerate() {
        if !token.starts_with(|c: char| c.is_ascii_digit()) {
            continue;
        }
        if token.contains('-') && token.chars().filter(char::is_ascii_digit).count() >= 2 {
            found.push((*token).to_owned());
        }
        if let Some(next) = tokens
            .get(index + 1)
            .filter(|next| next.chars().count() >= 3)
        {
            found.push(format!("{token} {next}"));
        }
    }
    found.into_iter()
}

/// Lowercase, straight quotes, single spaces: model output and HTML text differ in these.
fn normalise(text: &str) -> String {
    text.to_lowercase()
        .replace(['\u{2019}', '\u{2018}'], "'")
        .replace(['\u{201c}', '\u{201d}'], "\"")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "Apple confirmed a TCP bug that made Macs lose network after 49.7 days of uptime. \
                          The fix ships in macOS 26.2.";

    fn specifics(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    #[test]
    fn the_personal_brand_post_is_rejected() {
        let slop = "Everyone thinks they need a \"personal brand.\" Here's the truth: nobody cares about \
                    your personal brand. Stop focusing on \"building a brand\" and start focusing on \
                    \"building a community.\" The brand comes from the community. 🚀";
        assert!(check(slop, &[], SOURCE, "", &Style::STRICT).is_err());
    }

    #[test]
    fn engagement_bait_is_rejected() {
        for post in [
            "cursor now writes tests for you. agree?",
            "Thoughts?\n\nclaude shipped 49.7 days of uptime",
            "who else is still on macOS 26.2",
            "RT if your mac died after 49.7 days",
        ] {
            assert!(
                matches!(check_style(post, &Style::STRICT), Err(Rejection::Bait(_))),
                "{post}"
            );
        }
        assert_eq!(
            check_style("the tcp bug needs 49.7 days to show up", &Style::STRICT),
            Ok(())
        );
    }

    #[test]
    fn a_grounded_reaction_passes() {
        let post = "apple shipped a bug that kills your mac after 49.7 days of uptime\n\nwho is \
                    testing that, the intern who never sleeps";
        assert_eq!(
            check(
                post,
                &specifics(&["49.7 days of uptime"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
    }

    #[test]
    fn invented_quotes_from_famous_people_are_rejected() {
        let post = "sam altman: we need more compute\n\napple: macos 26.2 fixes the TCP bug";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Err(Rejection::UnsourcedSpeaker("sam altman".into()))
        );
        let post = "me after macos 26.2 :\n\napple: we fixed the TCP bug";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
        let post = "apple: macos 26.2 fixes the TCP bug\n\nmacs after 49.7 days:";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
    }

    #[test]
    fn invented_superlatives_and_restated_punchlines_are_rejected() {
        let post = "apple shipped the biggest TCP bug ever in macos 26.2";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Err(Rejection::UnsourcedSuperlative("biggest"))
        );
        let post = "macos 26.2 fixes the uptime bug\n\nuptime bug fixes landed";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Err(Rejection::RestatedPunchline)
        );
    }

    #[test]
    fn profile_facts_may_carry_numbers_but_not_replace_the_story() {
        let profile = "- Running Asterick pushes his laptop GPU past 90°C.";
        let post =
            "macos 26.2 fixed the TCP bug\n\nmeanwhile my gpu sits at 90c running a local model";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                profile,
                &Style::STRICT
            ),
            Ok(())
        );
        let post = "my gpu sits at 90c running a local model";
        assert_eq!(
            check(post, &[], SOURCE, profile, &Style::STRICT),
            Err(Rejection::NoSpecifics)
        );
    }

    #[test]
    fn a_short_setup_naming_the_headline_term_is_grounded() {
        let source = "HEADLINE: Rust 2027 ships\nURL: https://a.com\n\
                      HEADLINE: Google is working on a Live Tutor for Gemini Notebook\nURL: https://b.com";
        assert_eq!(
            check(
                "gemini reading my pdfs for free :",
                &[],
                source,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
        assert_eq!(
            check(
                "me reading my pdfs for free :",
                &[],
                source,
                "",
                &Style::STRICT
            ),
            Err(Rejection::NoSpecifics)
        );
    }

    #[test]
    fn status_codes_are_jokes_not_claims() {
        let post = "macos 26.2 is out and the update page is a 404";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
    }

    #[test]
    fn a_misquoted_specific_still_counts_when_the_post_shares_source_words() {
        let post = "macs lose network after 49.7 days and apple calls it a TCP bug";
        assert_eq!(
            check(
                post,
                &specifics(&["49.7-day bug"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
    }

    #[test]
    fn invented_numbers_and_missing_specifics_are_caught() {
        let post = "apple bug kills macs after 30 days lmao";
        assert_eq!(
            check(post, &specifics(&["TCP bug"]), SOURCE, "", &Style::STRICT),
            Err(Rejection::NoSpecifics)
        );
        let post = "macos 26.2 fixes the TCP bug for 90% of macs";
        assert_eq!(
            check(
                post,
                &specifics(&["macos 26.2"]),
                SOURCE,
                "",
                &Style::STRICT
            ),
            Err(Rejection::UnsupportedNumber("90".into()))
        );
    }

    #[test]
    fn his_posts_pass_the_style_his_data_sets() {
        // His best original: a capital, and an emoji that the old rules banned.
        let post = "Google dropped a banger \u{1F525} and then just forgot about it.";
        assert_eq!(check_style(post, &Style::STRICT), Err(Rejection::Emoji));
        let his = Style {
            emoji: Mode::Off,
            capital: Some((Mode::Warn, true)),
        };
        assert_eq!(check_style(post, &his), Ok(()));
        assert_eq!(
            check_style("so \u{1F525}\u{1F525}\u{1F525} good", &his),
            Err(Rejection::TooManyEmoji(3))
        );
        // The fixed rules stay fixed whatever the style says.
        assert_eq!(
            check_style("agree? \u{1F525}", &his),
            Err(Rejection::Bait("agree?"))
        );
        assert_eq!(check_fixed("see https://a.com"), Err(Rejection::Link));
        let strict = Style {
            emoji: Mode::Warn,
            capital: Some((Mode::Block, true)),
        };
        assert_eq!(
            check_style("lowercase start", &strict),
            Err(Rejection::Case)
        );
        assert_eq!(check_style("@sama Capital start", &strict), Ok(()));
    }

    #[test]
    fn house_rules() {
        let ok = specifics(&["macos 26.2"]);
        assert_eq!(
            check("macos 26.2 is out #apple", &ok, SOURCE, "", &Style::STRICT),
            Err(Rejection::Hashtag)
        );
        assert_eq!(
            check("macos 26.2 is out 🔥", &ok, SOURCE, "", &Style::STRICT),
            Err(Rejection::Emoji)
        );
        assert_eq!(
            check(
                "macos 26.2 https://apple.com",
                &ok,
                SOURCE,
                "",
                &Style::STRICT
            ),
            Err(Rejection::Link)
        );
        assert_eq!(
            check(
                "Stop ignoring macos 26.2 updates",
                &ok,
                SOURCE,
                "",
                &Style::STRICT
            ),
            Err(Rejection::Advice)
        );
        assert_eq!(
            check(&"a".repeat(281), &ok, SOURCE, "", &Style::STRICT),
            Err(Rejection::TooLong(281))
        );
    }

    #[test]
    fn an_original_must_name_its_subject_in_the_first_line() {
        let draft = "the agent tests its Kubernetes cluster better than i do:\n> curls it from outside\n> checks a wrong hostname gets a 404\n> takes a screenshot\nme: pods are running, ship it";
        assert!(matches!(
            check_subject(draft),
            Err(Rejection::UnnamedSubject(_))
        ));
        let rewrite = "Nginx had an AI agent build a Kubernetes cluster. it tested it better than i do:\n> curls it from outside\n> takes a screenshot\nme: pods are running, ship it";
        assert_eq!(check_subject(rewrite), Ok(()));
        assert!(check_subject("They shipped it").is_err());
        assert_eq!(check_subject("The Kubernetes team shipped it"), Ok(()));
    }

    #[test]
    fn self_promotion_and_slash_line_breaks_fail() {
        for text in [
            "Send me your website and I'll redo it",
            "Follow me for more Rust",
            "my portfolio is live",
            "see Vishu.com for the demo",
        ] {
            assert!(
                matches!(check_fixed(text), Err(Rejection::SelfPromo(_))),
                "{text}"
            );
        }
        assert_eq!(
            check_fixed(
                "How many tokens is your prompt before the user types anything? / mine is 1,155 in Asterick"
            ),
            Err(Rejection::SlashBreak)
        );
        assert_eq!(check_fixed("TCP / UDP\nmine is 1,155"), Ok(()));
    }

    const PROJECTS: &[&str] = &["Asterick", "Portfolio", "Relay"];

    #[test]
    fn my_site_as_the_gloss_of_portfolio_is_not_promotion() {
        for text in [
            "i'm Vitthal, a backend dev building in public, also Relay (Claude endpoint), Portfolio (my site)",
            "Portfolio, my site, says hello in giant words now",
            "my site, Portfolio, says hello in giant words now",
            "Portfolio is my website and it says hello now",
        ] {
            assert_eq!(check_fixed_for(text, PROJECTS), Ok(()), "{text}");
            // Without the project names it is still promotion.
            assert!(
                matches!(check_fixed(text), Err(Rejection::SelfPromo(_))),
                "{text}"
            );
        }
    }

    #[test]
    fn check_out_my_site_is_still_promotion() {
        for text in [
            "check out my site",
            "my site is live, Portfolio says hello",
            "my portfolio is live",
            "Relay is done. check out my portfolio",
        ] {
            assert!(
                matches!(
                    check_fixed_for(text, PROJECTS),
                    Err(Rejection::SelfPromo(_))
                ),
                "{text}"
            );
        }
    }

    const ASTERICK: &str = "HEADLINE: Asterick: fix: replies never repeat his lines, one catchphrase per set, 2-3 options that differ";

    #[test]
    fn at_most_is_not_a_superlative() {
        // Lab version 17.
        let text = "Asterick, my local AI that drafts X posts, has to sound like me without recycling me\n\nso now a reply never repeats my own lines, a set gets one catchphrase at most, and the 2-3 options have to differ";
        assert_eq!(check(text, &[], ASTERICK, "", &Style::STRICT), Ok(()));
        assert_eq!(
            check(
                "Asterick at first ran slow, now it drafts 2-3 options",
                &[],
                ASTERICK,
                "",
                &Style::STRICT
            ),
            Ok(())
        );
    }

    #[test]
    fn the_most_advanced_is_still_a_superlative() {
        assert_eq!(
            check(
                "Asterick is the most advanced app that drafts 2-3 options",
                &[],
                ASTERICK,
                "",
                &Style::STRICT
            ),
            Err(Rejection::UnsourcedSuperlative("most"))
        );
    }

    #[test]
    fn two_slots_is_a_concrete_detail() {
        // Lab versions 24 and 36.
        let relay = "HEADLINE: Relay: Gemini web: hourly cap, default 2 slots, Gemini API fallback when paused for a CAPTCHA or on failure, 503 for captcha, fallback count in /usage";
        let v24 = "Relay (my local server for AI calls) gives Gemini web only 2 slots by default\n\nmy projects call it like an OpenAI API to use Claude or Gemini, and if a captcha pauses the web route, the Gemini API takes over\n\nwhat do you fall back to when a captcha hits?";
        assert_eq!(check(v24, &[], relay, "", &Style::STRICT), Ok(()));
        let v36 = "asterick, my own AI for posts and job forms, drafts 2-3 different answers to one message\n\ni just pick the one that sounds right. it runs on my computer, and it's no longer allowed to hand me back lines i've already used";
        assert_eq!(check(v36, &[], ASTERICK, "", &Style::STRICT), Ok(()));
        // A count the source does not have is still no detail.
        assert_eq!(
            check("it got 3 more tabs now", &[], relay, "", &Style::STRICT),
            Err(Rejection::NoSpecifics)
        );
    }
}
