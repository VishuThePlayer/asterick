//! Posts about his own projects, thought through before they are written: a short plan (what
//! changed, why a stranger would care, the one number, which picture, an angle per version),
//! then two or three genuinely different versions in his voice. The checks here are plain code:
//! a version that reads as machine-written, or that rewords another, is thrown away.

use std::collections::HashSet;
use std::fmt::Write as _;

use serde::Deserialize;

use super::checks::{self, Mode, Style};
use super::guidance::Guidance;
use super::write::{PROFILE, Version, WriteError, complete_json};
use crate::model::{Message, ModelClient};
use crate::providers::guard;
use crate::store::StoryPlan;

const PLANNER: &str = include_str!("../../prompts/project_plan.md");
const WRITER: &str = include_str!("../../prompts/project_writer.md");
const PLAN_TOKENS: u32 = 900;
const WRITER_TOKENS: u32 = 1_800;
/// Versions written for one story, at most and at least.
pub const MAX_VERSIONS: usize = 3;
pub const MIN_VERSIONS: usize = 2;
/// Two versions sharing this much of their wording are one version said twice.
const ALIKE: f64 = 0.6;
/// The opening words compared to tell two versions that start the same way.
const OPENING_WORDS: usize = 5;

/// One way to tell the story.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Angle {
    #[serde(default)]
    pub format: String,
    pub angle: String,
    /// Whether this version's content needs to be seen: a UI, a chart, a number on a screen,
    /// terminal output, a before and after. A text-only post is fine otherwise.
    #[serde(default)]
    pub needs_picture: bool,
    /// Why it needs one, or why the words are enough.
    #[serde(default)]
    pub picture_why: String,
}

/// What was decided before writing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub summary: StoryPlan,
    pub angles: Vec<Angle>,
}

#[derive(Debug)]
pub enum Planned {
    Plan(Plan),
    /// Nothing here is worth a post, and why.
    Skip(String),
}

#[derive(Deserialize)]
struct PlanReply {
    skip: Option<String>,
    #[serde(default)]
    changed: String,
    #[serde(default)]
    why_care: String,
    #[serde(default)]
    number: String,
    #[serde(default)]
    picture: String,
    #[serde(default)]
    angles: Vec<Angle>,
}

fn planned(reply: PlanReply) -> Planned {
    if let Some(reason) = reply.skip.filter(|reason| !reason.trim().is_empty()) {
        return Planned::Skip(reason.trim().to_owned());
    }
    let mut angles: Vec<Angle> = Vec::new();
    for angle in reply.angles {
        let said = angle.angle.trim();
        // Two angles that say the same thing are one angle.
        if said.is_empty() || angles.iter().any(|known| alike(&known.angle, said)) {
            continue;
        }
        angles.push(Angle {
            format: angle.format.trim().to_lowercase(),
            angle: said.to_owned(),
            needs_picture: angle.needs_picture,
            picture_why: angle.picture_why.trim().to_owned(),
        });
    }
    angles.truncate(MAX_VERSIONS);
    if angles.len() < MIN_VERSIONS {
        return Planned::Skip(format!(
            "the plan found fewer than {MIN_VERSIONS} different ways to tell it"
        ));
    }
    Planned::Plan(Plan {
        summary: StoryPlan {
            changed: reply.changed.trim().to_owned(),
            why_care: reply.why_care.trim().to_owned(),
            number: reply.number.trim().to_owned(),
            picture: reply.picture.trim().to_owned(),
        },
        angles,
    })
}

/// Thinks the post through before it is written. `pictures` says what each file of his shows.
///
/// # Errors
/// The model could not answer.
pub async fn plan(
    model: &dyn ModelClient,
    facts: &str,
    pictures: &[String],
) -> Result<Planned, WriteError> {
    let mut prompt = format!("{facts}\nPICTURES\n");
    if pictures.is_empty() {
        prompt.push_str("none\n");
    }
    for picture in pictures {
        let _ = writeln!(prompt, "- {picture}");
    }
    let messages = [
        Message::System {
            content: PLANNER.to_owned(),
        },
        Message::User { content: prompt },
    ];
    Ok(planned(complete_json(model, &messages, PLAN_TOKENS).await?))
}

/// One version as the writer returned it.
#[derive(Debug, Clone)]
pub struct Take {
    /// The plan's angle this version was written for, with its call on a picture.
    pub plan: Angle,
    pub angle: String,
    /// What this version bets on, in the writer's words.
    pub why: String,
    pub version: Version,
}

#[derive(Debug)]
pub struct Takes {
    /// How the versions differ, in the writer's words.
    pub reasoning: String,
    pub takes: Vec<Take>,
}

#[derive(Deserialize)]
struct PostReply {
    #[serde(default)]
    angle: Option<usize>,
    #[serde(default)]
    why: String,
    #[serde(flatten)]
    version: Version,
}

#[derive(Deserialize)]
struct WriterReply {
    #[serde(default)]
    reasoning: String,
    #[serde(default)]
    posts: Vec<PostReply>,
}

/// How the first letter is typed: his house rule when it is enforced, his lowercase otherwise.
fn case_line(style: Style) -> &'static str {
    match style.capital {
        Some((Mode::Block, true)) => {
            "his own rule: the first letter of the post is a capital. after that, type the way he does when he is not trying: a lowercase \"i\" is fine."
        }
        _ => "lowercase, the way he types when he is not trying. a lowercase \"i\" is fine.",
    }
}

/// The writer's prompt, with his voice, his examples and his profile (private, for the guard).
#[must_use]
pub fn writer_prompt(guidance: &Guidance) -> String {
    guidance.fill(
        &WRITER
            .replace("{{CASE}}", case_line(guidance.style))
            .replace("{{PROFILE}}", &guard::private(PROFILE.trim_end())),
    )
}

fn plan_block(plan: &Plan) -> String {
    let summary = &plan.summary;
    let mut block = format!(
        "PLAN\nwhat changed: {}\nwhy a stranger would care: {}\nthe one number: {}\nthe picture: {}\n\nANGLES\n",
        summary.changed, summary.why_care, summary.number, summary.picture
    );
    for (index, angle) in plan.angles.iter().enumerate() {
        let picture = if angle.needs_picture { "yes" } else { "no" };
        let _ = writeln!(
            block,
            "{index}. ({}) {} [picture: {picture}. {}]",
            angle.format, angle.angle, angle.picture_why
        );
    }
    block
}

fn system(guidance: &Guidance, playbook: &str, learned: &str) -> String {
    let mut system = writer_prompt(guidance);
    system.push_str(playbook);
    if !learned.is_empty() {
        system.push_str("\n\n## What he has taught you\n");
        system.push_str(&guard::learned(learned));
    }
    system
}

fn takes(reply: WriterReply, plan: &Plan) -> Takes {
    let takes = reply
        .posts
        .into_iter()
        .enumerate()
        .filter(|(_, post)| !post.version.text.trim().is_empty())
        .take(MAX_VERSIONS)
        .map(|(index, post)| {
            let angle = plan.angles.get(post.angle.unwrap_or(index));
            let mut version = post.version;
            if version.format.trim().is_empty() {
                version.format = angle.map(|angle| angle.format.clone()).unwrap_or_default();
            }
            Take {
                plan: angle.cloned().unwrap_or_else(|| Angle {
                    format: version.format.clone(),
                    angle: String::new(),
                    needs_picture: false,
                    picture_why: String::new(),
                }),
                angle: angle.map(|angle| angle.angle.clone()).unwrap_or_default(),
                why: post.why.trim().to_owned(),
                version,
            }
        })
        .collect();
    Takes {
        reasoning: reply.reasoning.trim().to_owned(),
        takes,
    }
}

/// What a round of writing is given beyond the facts.
pub struct Brief<'a> {
    pub playbook: &'a str,
    pub learned: &'a str,
    /// Empty on the first round; why the round before fell short after.
    pub feedback: &'a str,
    pub guidance: &'a Guidance,
}

/// Writes one version per angle of the plan.
///
/// # Errors
/// The model could not answer.
pub async fn write_versions(
    model: &dyn ModelClient,
    facts: &str,
    plan: &Plan,
    brief: &Brief<'_>,
) -> Result<Takes, WriteError> {
    let mut prompt = format!("{facts}\n{}", plan_block(plan));
    if !brief.feedback.is_empty() {
        let _ = write!(prompt, "\nFEEDBACK\n{}", brief.feedback);
    }
    let messages = [
        Message::System {
            content: system(brief.guidance, brief.playbook, brief.learned),
        },
        Message::User { content: prompt },
    ];
    Ok(takes(
        complete_json(model, &messages, WRITER_TOKENS).await?,
        plan,
    ))
}

/// Writes one angle again, as a new version that does not reuse the wording of `others`.
///
/// # Errors
/// The model could not answer, or answered with no post.
pub async fn write_again(
    model: &dyn ModelClient,
    facts: &str,
    plan: &Plan,
    others: &[String],
    brief: &Brief<'_>,
) -> Result<Take, WriteError> {
    let mut prompt = format!(
        "{facts}\n{}\nWrite ONE new version, for angle 0 only. He asked for another take: start \
         from a different first line and a different shape than these, and reuse none of their \
         wording.\n",
        plan_block(plan)
    );
    for other in others {
        let _ = writeln!(prompt, "ALREADY WRITTEN\n{other}");
    }
    if !brief.feedback.is_empty() {
        let _ = write!(prompt, "\nFEEDBACK\n{}", brief.feedback);
    }
    let messages = [
        Message::System {
            content: system(brief.guidance, brief.playbook, brief.learned),
        },
        Message::User { content: prompt },
    ];
    let reply: WriterReply = complete_json(model, &messages, WRITER_TOKENS).await?;
    takes(reply, plan)
        .takes
        .into_iter()
        .next()
        .ok_or(WriteError::NoJson)
}

/// Words and shapes that give a machine, or a launch announcement, away. Whole words or phrases,
/// matched in lowercase.
const TELLS: &[&str] = &[
    "excited",
    "thrilled",
    "proud to",
    "happy to share",
    "happy to announce",
    "pleased to",
    "just shipped",
    "just dropped",
    "just launched",
    "game changer",
    "game-changer",
    "game changing",
    "revolutionary",
    "mind-blowing",
    "mind blowing",
    "masterpiece",
    "insane",
    "crazy",
    "huge",
    "massive",
    "blazing",
    "seamless",
    "seamlessly",
    "robust",
    "supercharge",
    "supercharged",
    "leverage",
    "leveraged",
    "leveraging",
    "delve",
    "unlock",
    "unlocks",
    "elevate",
    "cutting-edge",
    "cutting edge",
    "next level",
    "next-level",
    "here's what i learned",
    "here is what i learned",
    "here's the thing",
    "here's why",
    "the result?",
    "the best part?",
    "it's not just",
    "its not just",
    "not only",
    "let me explain",
    "stay tuned",
    "thoughts?",
];
const LONG_DASHES: [char; 3] = ['\u{2014}', '\u{2013}', '\u{2015}'];

fn has_phrase(lower: &str, phrase: &str) -> bool {
    lower.match_indices(phrase).any(|(at, _)| {
        let before = lower[..at].chars().next_back();
        let after = lower[at + phrase.len()..].chars().next();
        let inside = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
        // A phrase ending in punctuation ("the result?") needs no boundary after it.
        let open_end = phrase.ends_with(|c: char| !c.is_alphanumeric());
        !inside(before) && (open_end || !inside(after))
    })
}

/// Whether `text` reads like he typed it. The reason it does not, in plain words, otherwise.
///
/// # Errors
/// The text has a hype word, a long dash, a semicolon, stacked exclamation marks or emoji.
pub fn humanized(text: &str) -> Result<(), String> {
    if text.contains(LONG_DASHES) {
        return Err("has a long dash, which he never types".to_owned());
    }
    if text.contains(';') {
        return Err("has a semicolon, which he never types".to_owned());
    }
    let lower = text.to_lowercase();
    if let Some(tell) = TELLS.iter().find(|tell| has_phrase(&lower, tell)) {
        return Err(format!("says \"{tell}\", which reads as hype or a machine"));
    }
    if text.matches('!').count() > 1 {
        return Err("has more than one exclamation mark".to_owned());
    }
    let emoji = text.chars().filter(|c| checks::is_emoji(*c)).count();
    if emoji > 1 {
        return Err(format!("has {emoji} emoji; one at most"));
    }
    Ok(())
}

/// Words too common to tell two texts apart.
const FILLER: [&str; 18] = [
    "the", "a", "an", "to", "of", "in", "on", "is", "are", "it", "and", "or", "for", "with", "my",
    "i", "from", "was",
];

fn word_list(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '.' && c != ',')
        .map(|word| word.trim_matches(|c| c == '.' || c == ',' || c == '\''))
        .filter(|word| !word.is_empty() && !FILLER.contains(word))
        .map(str::to_owned)
        .collect()
}

/// Whether two texts are the same thing reworded: they open with the same words, or most of
/// their words are shared.
#[must_use]
pub fn alike(left: &str, right: &str) -> bool {
    let (left, right) = (word_list(left), word_list(right));
    if left.is_empty() || right.is_empty() {
        return false;
    }
    if left.len() >= OPENING_WORDS
        && right.len() >= OPENING_WORDS
        && left[..OPENING_WORDS] == right[..OPENING_WORDS]
    {
        return true;
    }
    let (a, b): (HashSet<&String>, HashSet<&String>) =
        (left.iter().collect(), right.iter().collect());
    let shared = a.intersection(&b).count();
    let all = a.union(&b).count();
    #[allow(clippy::cast_precision_loss, reason = "a post has a few dozen words")]
    let share = shared as f64 / all as f64;
    share >= ALIKE
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(json: &str) -> PlanReply {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn a_plan_keeps_two_or_three_different_angles_or_skips() {
        let Planned::Plan(plan) = planned(reply(
            r#"{"changed": "Asterick's prompt got shorter", "why_care": "local models are slow",
                "number": "1,155 tokens", "picture": "the token counter",
                "angles": [
                  {"format": "Measured", "angle": "open with the token count and what it is"},
                  {"format": "measured", "angle": "open with the token count and what it is"},
                  {"format": "question", "angle": "give his number, ask what others run",
                   "needs_picture": false, "picture_why": "the question carries it"},
                  {"format": "story", "angle": "the draft took too long, so he cut the prompt"},
                  {"format": "how", "angle": "one line on which parts he removed"}]}"#,
        )) else {
            panic!("a plan was expected");
        };
        let formats: Vec<&str> = plan.angles.iter().map(|a| a.format.as_str()).collect();
        assert_eq!(formats, ["measured", "question", "story"]);
        assert_eq!(plan.summary.number, "1,155 tokens");
        // The plan decides on a picture per version; without a word on it, none is needed.
        assert!(!plan.angles[0].needs_picture && !plan.angles[1].needs_picture);
        assert_eq!(plan.angles[1].picture_why, "the question carries it");

        assert!(matches!(
            planned(reply(r#"{"skip": "only a refactor"}"#)),
            Planned::Skip(reason) if reason == "only a refactor"
        ));
        assert!(matches!(
            planned(reply(
                r#"{"changed": "x", "angles": [{"format": "measured", "angle": "the number"}]}"#
            )),
            Planned::Skip(_)
        ));
    }

    #[test]
    fn hype_long_dashes_and_emoji_spam_do_not_read_like_him() {
        for slop in [
            "Excited to share that Asterick's prompt is 1,155 tokens",
            "asterick's prompt is 1,155 tokens \u{2014} down from 4,000",
            "cut asterick's prompt to 1,155 tokens; drafts are faster",
            "asterick's prompt is 1,155 tokens now. huge win",
            "asterick drafts faster now!! 1,155 tokens!",
            "asterick's prompt is 1,155 tokens \u{1F680}\u{1F525}",
            "cut the prompt. the result? 1,155 tokens",
        ] {
            assert!(humanized(slop).is_err(), "{slop}");
        }
        for his in [
            "cut asterick's system prompt from 4,000 to 1,155 tokens\n\ndrafts on my laptop went from 40s to 12s",
            "running GLM-4.7-Flash locally with llama.cpp on a 12 GB VRAM RTX 5070 Ti.\n\nwhat context sizes are you guys getting before performance hits a wall?",
            // "hugepages" and "unlocked" are not the hype words inside them.
            "turned on hugepages for llama.cpp, i unlocked nothing lol",
        ] {
            assert_eq!(humanized(his), Ok(()), "{his}");
        }
    }

    #[test]
    fn a_reworded_copy_is_told_from_a_different_way_in() {
        assert!(alike(
            "asterick's prompt is 1,155 tokens now",
            "cut asterick's prompt to 1,155 tokens"
        ));
        assert!(alike(
            "asterick, my local AI app, reads a prompt before every draft and it was slow",
            "asterick, my local AI app, reads 1,155 tokens now. used to be 4,000"
        ));
        assert!(!alike(
            "cut asterick's system prompt from 4,000 to 1,155 tokens\n\ndrafts went from 40s to 12s",
            "asterick drafts on a local model, and every draft waited 40s on a 4,000 token prompt. what do you guys keep in yours?"
        ));
    }

    #[test]
    fn the_writer_is_told_his_case_rule_and_reads_his_voice() {
        let mut guidance = Guidance::plain();
        assert!(writer_prompt(&guidance).contains("- lowercase, the way he types"));
        guidance.style.capital = Some((Mode::Block, true));
        let prompt = writer_prompt(&guidance);
        assert!(prompt.contains("the first letter of the post is a capital"));
        assert!(!prompt.contains("{{"));
        assert!(prompt.contains("Short, plain and casual"));
    }
}
