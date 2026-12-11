//! Deterministic checks a draft must pass before any model reviews it.

/// X's limit for accounts without Premium.
pub const MAX_CHARS: usize = 280;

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
    Link,
    Advice,
    NoSpecifics,
    UnsupportedNumber(String),
    UnsourcedSpeaker(String),
    UnsourcedSuperlative(&'static str),
    RestatedPunchline,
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
            Self::Link => f.write_str("has a link (links go in a reply)"),
            Self::Advice => f.write_str("reads as a generic advice post"),
            Self::NoSpecifics => f.write_str("uses no concrete detail from the source"),
            Self::UnsupportedNumber(number) => write!(f, "number {number} is not in the source"),
            Self::UnsourcedSuperlative(word) => {
                write!(f, "claims \"{word}\", which the source does not")
            }
            Self::RestatedPunchline => f.write_str("the last line restates the first"),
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
) -> Result<(), Rejection> {
    check_style(text)?;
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
    if let Some(word) = SUPERLATIVES
        .iter()
        .copied()
        .find(|word| has_phrase(&post, word) && !has_phrase(&source, word))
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

/// The house rules that apply to every post and reply, without the source-grounding checks.
pub fn check_style(text: &str) -> Result<(), Rejection> {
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
    if trimmed.chars().any(is_emoji) {
        return Err(Rejection::Emoji);
    }
    if lower.contains("http://") || lower.contains("https://") || lower.contains("www.") {
        return Err(Rejection::Link);
    }
    if is_advice(&lower) {
        return Err(Rejection::Advice);
    }
    if restates_setup(&lower) {
        return Err(Rejection::RestatedPunchline);
    }

    Ok(())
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

fn is_emoji(c: char) -> bool {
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
        assert!(check(slop, &[], SOURCE, "").is_err());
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
                matches!(check_style(post), Err(Rejection::Bait(_))),
                "{post}"
            );
        }
        assert_eq!(
            check_style("the tcp bug needs 49.7 days to show up"),
            Ok(())
        );
    }

    #[test]
    fn a_grounded_reaction_passes() {
        let post = "apple shipped a bug that kills your mac after 49.7 days of uptime\n\nwho is \
                    testing that, the intern who never sleeps";
        assert_eq!(
            check(post, &specifics(&["49.7 days of uptime"]), SOURCE, ""),
            Ok(())
        );
    }

    #[test]
    fn invented_quotes_from_famous_people_are_rejected() {
        let post = "sam altman: we need more compute\n\napple: macos 26.2 fixes the TCP bug";
        assert_eq!(
            check(post, &specifics(&["macos 26.2"]), SOURCE, ""),
            Err(Rejection::UnsourcedSpeaker("sam altman".into()))
        );
        let post = "me after macos 26.2 :\n\napple: we fixed the TCP bug";
        assert_eq!(check(post, &specifics(&["macos 26.2"]), SOURCE, ""), Ok(()));
        let post = "apple: macos 26.2 fixes the TCP bug\n\nmacs after 49.7 days:";
        assert_eq!(check(post, &specifics(&["macos 26.2"]), SOURCE, ""), Ok(()));
    }

    #[test]
    fn invented_superlatives_and_restated_punchlines_are_rejected() {
        let post = "apple shipped the biggest TCP bug ever in macos 26.2";
        assert_eq!(
            check(post, &specifics(&["macos 26.2"]), SOURCE, ""),
            Err(Rejection::UnsourcedSuperlative("biggest"))
        );
        let post = "macos 26.2 fixes the uptime bug\n\nuptime bug fixes landed";
        assert_eq!(
            check(post, &specifics(&["macos 26.2"]), SOURCE, ""),
            Err(Rejection::RestatedPunchline)
        );
    }

    #[test]
    fn profile_facts_may_carry_numbers_but_not_replace_the_story() {
        let profile = "- Running Asterick pushes his laptop GPU past 90°C.";
        let post =
            "macos 26.2 fixed the TCP bug\n\nmeanwhile my gpu sits at 90c running a local model";
        assert_eq!(
            check(post, &specifics(&["macos 26.2"]), SOURCE, profile),
            Ok(())
        );
        let post = "my gpu sits at 90c running a local model";
        assert_eq!(
            check(post, &[], SOURCE, profile),
            Err(Rejection::NoSpecifics)
        );
    }

    #[test]
    fn a_short_setup_naming_the_headline_term_is_grounded() {
        let source = "HEADLINE: Rust 2027 ships\nURL: https://a.com\n\
                      HEADLINE: Google is working on a Live Tutor for Gemini Notebook\nURL: https://b.com";
        assert_eq!(
            check("gemini reading my pdfs for free :", &[], source, ""),
            Ok(())
        );
        assert_eq!(
            check("me reading my pdfs for free :", &[], source, ""),
            Err(Rejection::NoSpecifics)
        );
    }

    #[test]
    fn status_codes_are_jokes_not_claims() {
        let post = "macos 26.2 is out and the update page is a 404";
        assert_eq!(check(post, &specifics(&["macos 26.2"]), SOURCE, ""), Ok(()));
    }

    #[test]
    fn a_misquoted_specific_still_counts_when_the_post_shares_source_words() {
        let post = "macs lose network after 49.7 days and apple calls it a TCP bug";
        assert_eq!(
            check(post, &specifics(&["49.7-day bug"]), SOURCE, ""),
            Ok(())
        );
    }

    #[test]
    fn invented_numbers_and_missing_specifics_are_caught() {
        let post = "apple bug kills macs after 30 days lmao";
        assert_eq!(
            check(post, &specifics(&["TCP bug"]), SOURCE, ""),
            Err(Rejection::NoSpecifics)
        );
        let post = "macos 26.2 fixes the TCP bug for 90% of macs";
        assert_eq!(
            check(post, &specifics(&["macos 26.2"]), SOURCE, ""),
            Err(Rejection::UnsupportedNumber("90".into()))
        );
    }

    #[test]
    fn house_rules() {
        let ok = specifics(&["macos 26.2"]);
        assert_eq!(
            check("macos 26.2 is out #apple", &ok, SOURCE, ""),
            Err(Rejection::Hashtag)
        );
        assert_eq!(
            check("macos 26.2 is out 🔥", &ok, SOURCE, ""),
            Err(Rejection::Emoji)
        );
        assert_eq!(
            check("macos 26.2 https://apple.com", &ok, SOURCE, ""),
            Err(Rejection::Link)
        );
        assert_eq!(
            check("Stop ignoring macos 26.2 updates", &ok, SOURCE, ""),
            Err(Rejection::Advice)
        );
        assert_eq!(
            check(&"a".repeat(281), &ok, SOURCE, ""),
            Err(Rejection::TooLong(281))
        );
    }
}
