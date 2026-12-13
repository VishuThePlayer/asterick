//! Posts about his own projects, thought through before they are written: a short plan (what
//! changed, why a stranger would care, the one number, which picture, an angle per version),
//! then two or three genuinely different versions in his voice. The checks here are plain code:
//! a version that reads as machine-written, or that rewords another, is thrown away.

use std::collections::HashSet;
use std::fmt::Write as _;

use serde::Deserialize;

use super::checks::{self, Mode, Style};
use super::guidance::Guidance;
use super::write::{LARP_RULE, PROFILE, Version, WriteError, complete_json};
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

/// Words the "what it is" beside a project's name takes, at the least and the most.
const GLOSS_WORDS: std::ops::RangeInclusive<usize> = 3..=15;
/// The most earlier reasons the plan is shown as "things he asked for before".
pub const ASKED_BEFORE: usize = 5;
/// The most corrections of his the prompts are shown.
pub const CORRECTIONS: usize = 4;

/// How the post stands to a reader who knows nothing about him.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PostMode {
    /// The account's own introduction: who he is, what he builds, one proof. The first post.
    Account,
    /// The first post about one project: what it is, why he built it, what it does now.
    Project,
    /// Every later post. It still stands alone.
    #[default]
    Normal,
}

impl PostMode {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Account => "account",
            Self::Project => "project",
            Self::Normal => "normal",
        }
    }

    #[must_use]
    pub fn parse(text: &str) -> Self {
        match text {
            "account" => Self::Account,
            "project" => Self::Project,
            _ => Self::Normal,
        }
    }
}

/// What a plan and a writer are told beyond the facts: how the post must introduce itself, his
/// note when he asked for a retry, what the story was before, and what he asked for before.
#[derive(Debug, Clone, Copy, Default)]
pub struct Ask<'a> {
    pub mode: PostMode,
    /// The project the post is about.
    pub project: Option<&'a str>,
    /// The projects he may post about, each with what it is.
    pub projects: &'a [(String, String)],
    /// His reason for the retry: the top-priority instruction.
    pub reason: Option<&'a str>,
    /// The plan and versions he did not like.
    pub earlier: &'a str,
    /// Reasons he gave on earlier retries.
    pub before: &'a [String],
    /// What he changed or chose on earlier posts: his voice.
    pub corrections: &'a [String],
    /// The shape of the chosen version of his last posted stories, newest first: the planner
    /// does not offer one used twice lately.
    pub recent_shapes: &'a [String],
}

impl Ask<'_> {
    /// What the strict editor is told about this post in particular.
    #[must_use]
    pub fn editor_note(&self) -> String {
        let project = self.project.unwrap_or("the project");
        let mut note = match self.mode {
            PostMode::Account => "This is the account's introduction, the first post on it. Reject any candidate that does not say who he is (a backend developer), name what he builds with a few plain words on each, and give one real proof.".to_owned(),
            PostMode::Project => format!(
                "FIRST POST about {project}. It must introduce it: what {project} is in plain words a stranger understands, why he built it, what it does now with one concrete proof, then the hook. Reject any candidate that does not say what {project} is, or that opens with a line that assumes the reader knows it."
            ),
            PostMode::Normal => format!(
                "Every post stands alone, because new followers never saw the earlier ones. Reject any candidate that names {project} without saying in plain words what it is, or that opens with jargon that assumes prior knowledge."
            ),
        };
        if let Some(reason) = self.reason {
            let _ = write!(
                note,
                "\nHe asked for this post again and said: {reason}. A candidate that does not fix that is not good enough."
            );
        }
        note
    }

    /// The block both prompts get: his note first, then how the post introduces itself.
    #[must_use]
    pub fn block(&self) -> String {
        let mut block = String::new();
        if let Some(reason) = self.reason {
            let _ = write!(
                block,
                "\nHIS NOTE (top priority: do this before anything else, even over the angles \
                 you would otherwise pick)\nHe asked for this post again and said: {reason}\n"
            );
            if !self.earlier.is_empty() {
                let _ = write!(
                    block,
                    "\nWHAT HE DIDN'T LIKE (do not repeat its plan, its first lines or its wording)\n{}\n",
                    self.earlier
                );
            }
        }
        if !self.before.is_empty() {
            block.push_str("\nTHINGS HE ASKED FOR BEFORE (on other posts, keep them in mind)\n");
            for reason in self.before {
                let _ = writeln!(block, "- {reason}");
            }
        }
        if !self.corrections.is_empty() {
            block.push_str(
                "\nHIS CORRECTIONS (what he changed or chose on earlier posts: this is his voice, follow it)\n",
            );
            for correction in self.corrections {
                let _ = writeln!(block, "- {correction}");
            }
        }
        let project = self.project.unwrap_or("the project");
        match self.mode {
            PostMode::Account => {
                block.push_str(
                    "\nMODE: intro: account\nNothing has been posted on this account yet. This post \
                     is the account's introduction: who he is (a backend developer building \
                     local-first AI tools in public), and the one project below that proves it, \
                     with one real proof from the FACTS. The others get at most one clause \
                     together. Never a list of names with labels. Do not make it about one day's \
                     commit.\nPROJECTS\n",
                );
                for (name, what) in self.projects {
                    let _ = writeln!(block, "- {name}: {what}");
                }
            }
            PostMode::Project => {
                let _ = write!(
                    block,
                    "\nMODE: first_post: true\nThis is the first post ever about {project}. It \
                     introduces it: a stranger must come away knowing what it is and why he built \
                     it. No fixed order. Never open with a line that assumes the reader knows \
                     {project}.\n"
                );
            }
            PostMode::Normal => {
                let _ = write!(
                    block,
                    "\nMODE: normal\nThe post stands alone: new followers never saw the earlier \
                     ones. The first time {project} is named, say in 3 to 15 plain words what it is, \
                     like \"vider (my rust engine that turns scenes into gifs)\".\n"
                );
            }
        }
        block
    }
}

/// Words that open a description of what a project is.
const DETERMINERS: [&str; 5] = ["my", "a", "an", "the", "our"];
/// Words a description before the name does not run through: "fixed my bug in asterick" says
/// nothing about what asterick is.
const NOT_A_GLOSS: [&str; 15] = [
    "in", "on", "for", "to", "with", "of", "at", "from", "into", "about", "and", "or", "but",
    "than", "by",
];

fn word_count(text: &str) -> usize {
    text.split_whitespace().count()
}

/// The words after a project's name that say what it is: " (my local AI app)", ", my local AI
/// app," (with or without a space before the comma) or " is my local AI app.".
fn gloss_after(after: &str) -> Option<usize> {
    let after = after.strip_prefix("'s").unwrap_or(after);
    if let Some(rest) = after.strip_prefix(" (") {
        let end = rest.find([')', '\n']).unwrap_or(rest.len());
        return Some(word_count(&rest[..end]));
    }
    let rest = after
        .strip_prefix(", ")
        .or_else(|| after.strip_prefix(" , "))
        .or_else(|| after.strip_prefix(" is "))?;
    let first = rest.split_whitespace().next()?;
    if !DETERMINERS.contains(&first) {
        return None;
    }
    let end = rest
        .find([',', '\n', '.', ')', '?', '!'])
        .unwrap_or(rest.len());
    Some(word_count(&rest[..end]))
}

/// The words before a project's name that say what it is, in the same sentence: "a local AI app
/// called asterick", "my local AI app asterick", "my personal site, portfolio".
fn gloss_before(before: &str) -> Option<usize> {
    let (rest, openers): (&str, &[&str]) = if let Some(rest) = before.strip_suffix(" called ") {
        (rest, &DETERMINERS)
    } else if let Some(rest) = before.strip_suffix(", ") {
        (rest, &["my", "our"])
    } else {
        (before.strip_suffix(' ')?, &["my", "our"])
    };
    let sentence = rest
        .rfind(['.', '\n', '!', '?', '(', ')', ',', ':'])
        .map_or(rest, |at| &rest[at + 1..]);
    let words: Vec<&str> = sentence.split_whitespace().collect();
    let mut count = 0;
    for word in words.iter().rev() {
        count += 1;
        if openers.contains(word) {
            return Some(count);
        }
        if openers.len() < DETERMINERS.len() && NOT_A_GLOSS.contains(word) {
            return None;
        }
        if count > *GLOSS_WORDS.end() {
            break;
        }
    }
    None
}

/// Whether the first mention of `name` in `text` says what it is, right before or after it. The
/// reason it does not, in plain words, otherwise. A text that never names it is left to the
/// subject check. Whether the description is any good is the editor's to judge.
fn says_what_it_is(text: &str, name: &str) -> Result<(), String> {
    let lower = text.to_lowercase();
    let name = name.to_lowercase();
    let Some(at) = lower.match_indices(&name).map(|(at, _)| at).find(|at| {
        let before = lower[..*at].chars().next_back();
        let after = lower[at + name.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    }) else {
        return Ok(());
    };
    let found = [
        gloss_after(&lower[at + name.len()..]),
        gloss_before(&lower[..at]),
    ];
    if found
        .iter()
        .flatten()
        .any(|words| GLOSS_WORDS.contains(words))
    {
        return Ok(());
    }
    match found.iter().flatten().next() {
        Some(words) => Err(format!(
            "says what {name} is in {words} words; it takes 3 to 15, like \"{name} (my local AI app)\" or \"a local AI app called {name}\""
        )),
        None => Err(format!(
            "names {name} without saying what it is, so a stranger cannot follow; say it in 3 to 15 words right before or after the name, like \"{name} (my local AI app)\" or \"a local AI app called {name}\""
        )),
    }
}

/// Whether `text` introduces what it has to, for its mode. The reason it does not otherwise.
///
/// # Errors
/// The post names a project without saying what it is, or, as the account's intro, does not say
/// who he is and what he builds.
pub fn introduced(text: &str, ask: &Ask<'_>) -> Result<(), String> {
    match ask.mode {
        PostMode::Normal | PostMode::Project => ask
            .project
            .map_or(Ok(()), |project| says_what_it_is(text, project)),
        PostMode::Account => {
            let lower = text.to_lowercase();
            if !lower.contains("backend") {
                return Err(
                    "the account intro never says who he is: a backend developer".to_owned(),
                );
            }
            let named: Vec<&str> = ask
                .projects
                .iter()
                .map(|(name, _)| name.as_str())
                .filter(|name| lower.contains(&name.to_lowercase()))
                .collect();
            if named.len() < ask.projects.len().min(2) {
                return Err("the account intro names too few of the projects he builds".to_owned());
            }
            named
                .iter()
                .try_for_each(|name| says_what_it_is(text, name))
        }
    }
}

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
    /// Stored as: `about` in `changed`, the tension in `why_care`, the one fact in `number` and
    /// the context in `intro`.
    pub summary: StoryPlan,
    /// What is true and stays out of this post. Not stored: the writer reads it once.
    pub leave_out: String,
    /// The one kind of person who would forward it to a friend, and why, or "nobody". Not stored.
    pub send_to: String,
    pub angles: Vec<Angle>,
}

#[derive(Debug)]
pub enum Planned {
    Plan(Plan),
    /// Nothing here is worth a post, and why.
    Skip(String),
}

/// The shapes a post can take. A version told "your choice" picks its own.
pub const SHAPES: [&str; 5] = ["story", "number", "hot take", "question", "larp"];
/// A shape used this often among his recent posts is not offered again.
const SHAPE_REPEATS: usize = 2;

#[derive(Deserialize)]
struct PlanReply {
    skip: Option<String>,
    #[serde(default)]
    fact: String,
    #[serde(default)]
    tension: String,
    #[serde(default)]
    context: String,
    #[serde(default)]
    shape: String,
    #[serde(default)]
    other_shape: String,
    #[serde(default)]
    leave_out: String,
    #[serde(default)]
    send_to: String,
    #[serde(default)]
    about: String,
    #[serde(default)]
    picture: String,
    #[serde(default)]
    needs_picture: bool,
    #[serde(default)]
    picture_why: String,
}

/// The versions the plan's shapes make: its shape, the other shape (or the writer's choice), and
/// the boldest telling. The plan writes no line of them.
fn versions_of(shape: &str, other: &str, needs_picture: bool, picture_why: &str) -> Vec<Angle> {
    let other = if other == shape { "" } else { other };
    let bold = if shape == "larp" || other == "larp" {
        (
            String::new(),
            "the plainest telling: no pose, the fact said straight".to_owned(),
        )
    } else {
        (
            "larp".to_owned(),
            "the boldest: larp, he plays it up and the fact stays exact".to_owned(),
        )
    };
    let second = if other.is_empty() {
        (
            String::new(),
            "your choice of shape, not the one above".to_owned(),
        )
    } else {
        (other.to_owned(), format!("shape: {other}"))
    };
    [(shape.to_owned(), format!("shape: {shape}")), second, bold]
        .into_iter()
        .map(|(format, angle)| Angle {
            format,
            angle,
            needs_picture,
            picture_why: picture_why.to_owned(),
        })
        .collect()
}

fn planned(reply: PlanReply, mode: PostMode) -> Result<Planned, WriteError> {
    if let Some(reason) = reply.skip.filter(|reason| !reason.trim().is_empty()) {
        return Ok(Planned::Skip(reason.trim().to_owned()));
    }
    let (fact, tension) = (reply.fact.trim(), reply.tension.trim());
    if fact.is_empty() || tension.is_empty() {
        return Err(WriteError::ThinPlan(MIN_VERSIONS));
    }
    let shape = reply.shape.trim().to_lowercase();
    let shape = if shape.is_empty() {
        "story".to_owned()
    } else {
        shape
    };
    let other = reply.other_shape.trim().to_lowercase();
    let mut angles = versions_of(
        &shape,
        &other,
        reply.needs_picture,
        reply.picture_why.trim(),
    );
    angles.truncate(MAX_VERSIONS);
    Ok(Planned::Plan(Plan {
        summary: StoryPlan {
            changed: reply.about.trim().to_owned(),
            why_care: tension.to_owned(),
            number: fact.to_owned(),
            picture: reply.picture.trim().to_owned(),
            intro: reply.context.trim().to_owned(),
            mode: mode.as_str().to_owned(),
        },
        leave_out: reply.leave_out.trim().to_owned(),
        send_to: reply.send_to.trim().to_owned(),
        angles,
    }))
}

/// The shapes used twice or more among his recent posts: not on offer this time.
fn worn_shapes(recent: &[String]) -> Vec<&str> {
    SHAPES
        .into_iter()
        .filter(|shape| {
            recent
                .iter()
                .filter(|used| used.trim().eq_ignore_ascii_case(shape))
                .count()
                >= SHAPE_REPEATS
        })
        .collect()
}

/// Thinks the post through before it is written. `pictures` says what each file of his shows.
///
/// # Errors
/// The model could not answer.
pub async fn plan(
    model: &dyn ModelClient,
    facts: &str,
    pictures: &[String],
    ask: &Ask<'_>,
) -> Result<Planned, WriteError> {
    let mut prompt = format!("{facts}\nPICTURES\n");
    if pictures.is_empty() {
        prompt.push_str("none\n");
    }
    for picture in pictures {
        let _ = writeln!(prompt, "- {picture}");
    }
    if !ask.recent_shapes.is_empty() {
        let _ = writeln!(
            prompt,
            "\nRECENT SHAPES (his last posts, newest first)\n{}",
            ask.recent_shapes.join(", ")
        );
        let worn = worn_shapes(ask.recent_shapes);
        if !worn.is_empty() {
            let _ = writeln!(prompt, "Not available this time: {}", worn.join(", "));
        }
    }
    prompt.push_str(&ask.block());
    let messages = [
        Message::System {
            content: PLANNER.to_owned(),
        },
        Message::User { content: prompt },
    ];
    planned(
        complete_json(model, &messages, PLAN_TOKENS).await?,
        ask.mode,
    )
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
    /// Four other first lines the writer offers for it, unchecked.
    pub hooks: Vec<String>,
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
    #[serde(default)]
    hooks: Vec<String>,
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

/// His originals start with a capital this often, or more, and the writer is told so.
const CAPITAL_SHARE: f64 = 0.6;

/// How the first letter is typed: his house rule when it is enforced, his own habit when most of
/// his originals start with a capital, his lowercase otherwise.
fn case_line(style: Style, (capitals, originals): (usize, usize)) -> String {
    match style.capital {
        Some((Mode::Block, true)) => {
            "his own rule: the first letter of the post is a capital. after that, type the way he does when he is not trying: a lowercase \"i\" is fine.".to_owned()
        }
        #[allow(clippy::cast_precision_loss, reason = "he has a few hundred posts at most")]
        _ if originals > 0 && capitals as f64 / originals as f64 >= CAPITAL_SHARE => format!(
            "{capitals} of his {originals} posts start with a capital, so start with one. after that, type the way he does when he is not trying: a lowercase \"i\" is fine."
        ),
        _ => "lowercase, the way he types when he is not trying. a lowercase \"i\" is fine.".to_owned(),
    }
}

/// The writer's prompt, with his voice, his moves and his profile (private, for the guard).
#[must_use]
pub fn writer_prompt(guidance: &Guidance) -> String {
    guidance.fill(
        &WRITER
            .replace("{{CASE}}", &case_line(guidance.style, guidance.capitals))
            .replace("{{LARP_RULE}}", LARP_RULE.trim_end())
            .replace("{{PROFILE}}", &guard::private(PROFILE.trim_end())),
    )
}

/// What the writer is told about the post: the brief (never the owner's "about"), then one
/// shape per version.
fn plan_block(plan: &Plan) -> String {
    let summary = &plan.summary;
    let mut block = format!(
        "BRIEF\nthe one fact: {}\nthe tension: {}\n",
        summary.number, summary.why_care
    );
    if !summary.intro.is_empty() {
        let _ = writeln!(block, "context: {}", summary.intro);
    }
    if !plan.leave_out.is_empty() {
        let _ = writeln!(block, "leave out: {}", plan.leave_out);
    }
    if !plan.send_to.is_empty() {
        let _ = writeln!(block, "send to: {}", plan.send_to);
    }
    block.push_str("\nVERSIONS\n");
    for (index, angle) in plan.angles.iter().enumerate() {
        let picture = if angle.needs_picture { "yes" } else { "no" };
        let _ = writeln!(
            block,
            "{index}. {} [picture: {picture}. {}]",
            angle.angle, angle.picture_why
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
                hooks: post.hooks,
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
    pub ask: Ask<'a>,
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
    let mut prompt = format!("{facts}\n{}{}", plan_block(plan), brief.ask.block());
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
        "{facts}\n{}{}\nWrite ONE new version, for version 0 only. He asked for another take: start \
         from a different first line and a different shape than these, and reuse none of their \
         wording.\n",
        plan_block(plan),
        brief.ask.block()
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

/// Words of his that are playful, not a launch announcement: one right beside a real number is
/// his tone ("huge: 427 to 656 tok/s"); stacked, or with nothing beside them, they are empty hype.
const PLAYFUL: [&str; 7] = [
    "insane",
    "huge",
    "massive",
    "blazing",
    "mind-blowing",
    "mind blowing",
    "next level",
];
/// How many words from its number a playful word may sit, in the same sentence.
const BESIDE: usize = 3;

/// The sentences of a post: a full stop counts only before a space or the end, so "1.5x" holds.
fn sentences(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        let ends = matches!(c, '!' | '?' | '\n')
            || (c == '.' && chars.peek().is_none_or(|(_, next)| next.is_whitespace()));
        if ends {
            found.push(&text[start..at]);
            start = at + c.len_utf8();
        }
    }
    found.push(&text[start..]);
    found
}

/// Whether the one playful word in `lower` sits within [`BESIDE`] words of a number, in the same
/// sentence.
fn backed_by_a_number(lower: &str, word: &str) -> bool {
    sentences(lower).into_iter().any(|sentence| {
        let numbers: Vec<usize> = sentence
            .split_whitespace()
            .enumerate()
            .filter(|(_, token)| token.contains(|c: char| c.is_ascii_digit()))
            .map(|(index, _)| index)
            .collect();
        sentence.match_indices(word).any(|(at, _)| {
            let index = sentence[..at].split_whitespace().count();
            numbers.iter().any(|number| number.abs_diff(index) <= BESIDE)
        })
    })
}

/// Whether `text` reads like he typed it. The reason it does not, in plain words, otherwise. One
/// playful word passes right beside the number that earns it; launch talk ("just shipped", "game
/// changer") never does. The project writer and the autopilot gate use this one rule.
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
    let playful: Vec<&str> = PLAYFUL
        .into_iter()
        .filter(|word| has_phrase(&lower, word))
        .collect();
    let backed = matches!(playful.as_slice(), [word] if backed_by_a_number(&lower, word));
    if let Some(tell) = TELLS
        .iter()
        .find(|tell| has_phrase(&lower, tell) && !(backed && PLAYFUL.contains(tell)))
    {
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

    const A_PLAN: &str = r#"{"fact": "the system prompt went from 4,000 to 1,155 tokens",
        "tension": "he expected the model to be slow, and it was his own prompt",
        "context": "asterick: his local AI app on a laptop gpu",
        "shape": "Story", "other_shape": "question",
        "leave_out": "the new settings page",
        "send_to": "a dev whose prompt eats their context, to show where the tokens go",
        "about": "the prompt cut and why drafts are faster",
        "picture": "the token counter", "needs_picture": true,
        "picture_why": "the counter on screen is the proof"}"#;

    #[test]
    fn the_plan_carries_one_fact_and_one_tension_and_no_angle_text() {
        let Ok(Planned::Plan(plan)) = planned(reply(A_PLAN), PostMode::Normal) else {
            panic!("a plan was expected");
        };
        assert_eq!(plan.summary.number, "the system prompt went from 4,000 to 1,155 tokens");
        assert!(plan.summary.why_care.starts_with("he expected"));
        assert_eq!(plan.summary.changed, "the prompt cut and why drafts are faster");
        assert_eq!(plan.summary.intro, "asterick: his local AI app on a laptop gpu");
        assert_eq!(plan.leave_out, "the new settings page");
        // The versions are built from the shapes, not from lines the planner wrote.
        let formats: Vec<&str> = plan.angles.iter().map(|a| a.format.as_str()).collect();
        assert_eq!(formats, ["story", "question", "larp"]);
        assert_eq!(plan.angles[0].angle, "shape: story");
        assert!(plan.angles.iter().all(|a| a.needs_picture));
        // Without another shape the writer picks one; with larp taken, the third is the plainest.
        let Ok(Planned::Plan(plan)) = planned(
            reply(r#"{"fact": "81 s", "tension": "it was 4 minutes", "shape": "larp"}"#),
            PostMode::Normal,
        ) else {
            panic!("a plan was expected");
        };
        assert_eq!(plan.angles[1].angle, "your choice of shape, not the one above");
        assert!(plan.angles[2].angle.starts_with("the plainest"));
        assert!(!plan.angles[0].needs_picture);

        // The writer gets the brief and the shapes; the owner's "about" is not in it.
        let block = plan_block(&plan);
        assert!(block.starts_with("BRIEF\nthe one fact: 81 s\nthe tension: it was 4 minutes"));
        assert!(block.contains("\nVERSIONS\n0. shape: larp"));
        let Ok(Planned::Plan(full)) = planned(reply(A_PLAN), PostMode::Normal) else {
            panic!("a plan was expected");
        };
        let block = plan_block(&full);
        assert!(block.contains("leave out: the new settings page"));
        assert!(!block.contains("the prompt cut and why drafts are faster"));
        assert!(!block.contains("what changed") && !block.contains("ANGLES"));

        assert!(matches!(
            planned(reply(r#"{"skip": "only a refactor"}"#), PostMode::Normal),
            Ok(Planned::Skip(reason)) if reason == "only a refactor"
        ));
    }

    #[test]
    fn the_brief_carries_send_to() {
        let Ok(Planned::Plan(plan)) = planned(reply(A_PLAN), PostMode::Normal) else {
            panic!("a plan was expected");
        };
        assert!(plan_block(&plan).contains(
            "send to: a dev whose prompt eats their context, to show where the tokens go\n"
        ));
        let Ok(Planned::Plan(bare)) = planned(
            reply(r#"{"fact": "81 s", "tension": "it was 4 minutes", "shape": "number"}"#),
            PostMode::Normal,
        ) else {
            panic!("a plan was expected");
        };
        assert!(!plan_block(&bare).contains("send to"));
    }

    #[test]
    fn a_plan_without_a_tension_is_thin() {
        for thin in [
            r#"{"fact": "1,155 tokens", "tension": " ", "shape": "number"}"#,
            r#"{"fact": "", "tension": "it was slow", "shape": "story"}"#,
            r#"{"changed": "x", "angles": [{"format": "measured", "angle": "the number"}]}"#,
        ] {
            assert!(
                matches!(planned(reply(thin), PostMode::Normal), Err(WriteError::ThinPlan(_))),
                "{thin}"
            );
        }
    }

    /// Answers with one plan and keeps the message it was sent.
    struct Planner(std::sync::Mutex<String>);

    #[async_trait::async_trait]
    impl ModelClient for Planner {
        async fn chat(
            &self,
            request: crate::model::ChatRequest<'_>,
        ) -> Result<crate::model::ChatStream, crate::model::ModelError> {
            *self.0.lock().unwrap() = request.messages[1].text().to_string();
            let events = [
                Ok(crate::model::ChatEvent::TextDelta(A_PLAN.to_owned())),
                Ok(crate::model::ChatEvent::Done {
                    finish: crate::model::FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(futures_util::stream::iter(events)))
        }
    }

    #[tokio::test]
    async fn a_shape_used_twice_lately_is_not_offered() {
        let recent = ["number".to_owned(), "story".to_owned(), "Number".to_owned()];
        let ask = Ask {
            recent_shapes: &recent,
            ..alone(PostMode::Normal)
        };
        let model = Planner(std::sync::Mutex::default());
        assert!(matches!(
            plan(&model, "FACTS\n- 81 s", &[], &ask).await,
            Ok(Planned::Plan(_))
        ));
        let asked = model.0.lock().unwrap().clone();
        assert!(asked.contains("RECENT SHAPES (his last posts, newest first)\nnumber, story, Number"));
        assert!(asked.contains("Not available this time: number\n"), "{asked}");
        assert_eq!(worn_shapes(&recent[1..]), Vec::<&str>::new());
        // With nothing posted yet, nothing is said about shapes.
        plan(&model, "FACTS\n- 81 s", &[], &alone(PostMode::Normal))
            .await
            .unwrap();
        assert!(!model.0.lock().unwrap().contains("RECENT SHAPES"));
    }

    fn alone(mode: PostMode) -> Ask<'static> {
        Ask {
            mode,
            project: Some("Vider"),
            ..Ask::default()
        }
    }

    #[test]
    fn every_post_says_what_the_project_is_the_first_time_it_names_it() {
        let normal = alone(PostMode::Normal);
        for fine in [
            "vider (my rust engine that turns scenes into gifs) fits 4 tools in 420 tokens",
            "Vider, my scene to gif engine, fits 4 tools in 420 tokens",
            "vider is my rust gif engine. it fits 4 tools in 420 tokens",
        ] {
            assert_eq!(introduced(fine, &normal), Ok(()), "{fine}");
        }
        for jargon in [
            "Vider fits 4 MCP tools in ~420 tokens",
            "cut vider's prompt to 420 tokens",
            "vider (engine) fits 4 tools",
            "vider (my rust engine that turns the scenes i write into gifs for people on old laptops and phones) is small",
        ] {
            assert!(introduced(jargon, &normal).is_err(), "{jargon}");
        }
        // Only the first mention has to say it.
        assert_eq!(
            introduced(
                "my gif tool vider, a rust scene engine, is fast. vider is small",
                &normal
            ),
            Ok(())
        );
    }

    #[test]
    fn a_gloss_may_come_before_or_after_the_name_in_his_own_words() {
        let ask = |project: &'static str| Ask {
            mode: PostMode::Normal,
            project: Some(project),
            ..Ask::default()
        };
        for (project, fine) in [
            (
                "Asterick",
                "i built a local AI app called Asterick and it drafts my posts",
            ),
            ("Asterick", "my local AI app Asterick starts in 81 s now"),
            (
                "Asterick",
                "Asterick , my local AI app , starts in 81 s now",
            ),
            (
                "Portfolio",
                "my personal site, Portfolio, starts by saying hello in giant words",
            ),
            (
                "Relay",
                "Relay is a program on my computer that connects my projects to AI like Claude and Gemini",
            ),
            // Lab versions 45 and 37.
            (
                "Asterick",
                "asterick, my local AI app that drafts posts and fills job forms, starts a chat with 1,155 tokens of instructions\n\nhow big is yours before the user says anything?",
            ),
            (
                "Relay",
                "Relay is a program on my computer that connects my projects to AI like Claude and Gemini\n\nmy project \u{2192} Relay \u{2192} Claude\nor \u{2192} Gemini website (2 slots by default)",
            ),
        ] {
            assert_eq!(introduced(fine, &ask(project)), Ok(()), "{fine}");
        }
        for bare in [
            "Asterick now starts in 81 s",
            "Asterick is great",
            "fixed my startup bug in Asterick",
        ] {
            assert!(introduced(bare, &ask("Asterick")).is_err(), "{bare}");
        }
    }

    #[test]
    fn the_account_intro_says_who_he_is_and_names_what_he_builds() {
        let projects = [
            ("Asterick".to_owned(), "a local AI workbench".to_owned()),
            ("Vider".to_owned(), "a gif engine".to_owned()),
        ];
        let ask = Ask {
            mode: PostMode::Account,
            projects: &projects,
            ..Ask::default()
        };
        assert_eq!(
            introduced(
                "i'm a backend dev building local ai tools in public\n\nasterick (my local AI workbench) runs on a laptop gpu\nvider (my rust gif engine) is next",
                &ask
            ),
            Ok(())
        );
        assert!(introduced("asterick (my local AI workbench) runs fast", &ask).is_err());
        assert!(
            introduced(
                "backend dev. asterick (my local AI workbench) and vider are mine",
                &ask
            )
            .is_err()
        );
    }

    #[test]
    fn the_prompt_block_puts_his_note_first_and_names_the_mode() {
        let before = ["too generic".to_owned()];
        let ask = Ask {
            reason: Some("nobody knows what this is"),
            earlier: "- (story) old text",
            before: &before,
            ..alone(PostMode::Project)
        };
        let block = ask.block();
        assert!(block.starts_with("\nHIS NOTE"));
        assert!(block.contains("nobody knows what this is"));
        assert!(block.contains("WHAT HE DIDN'T LIKE"));
        assert!(block.contains("THINGS HE ASKED FOR BEFORE"));
        assert!(block.contains("first_post: true"));
        assert!(alone(PostMode::Normal).block().contains("MODE: normal"));
    }

    #[test]
    fn hype_long_dashes_and_emoji_spam_do_not_read_like_him() {
        for slop in [
            "Excited to share that Asterick's prompt is 1,155 tokens",
            "asterick's prompt is 1,155 tokens \u{2014} down from 4,000",
            "cut asterick's prompt to 1,155 tokens; drafts are faster",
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
            // His catchphrase, not hype.
            "The crazy thing is while working on this project I created another project called Comma",
        ] {
            assert_eq!(humanized(his), Ok(()), "{his}");
        }
    }

    #[test]
    fn a_big_word_beside_its_number_passes_and_alone_it_fails() {
        for his in [
            "huge: 427 to 656 tok/s on the same laptop",
            "Relay is huge now lol: 427 to 656 tok/s on the same laptop",
            "asterick (my local AI app) starts in 81 s now, insane",
            "the 1.5x was insane honestly",
        ] {
            assert_eq!(humanized(his), Ok(()), "{his}");
        }
        for hype in [
            "Relay got a huge upgrade today",
            "huge day for asterick, the system prompt is 1,155 tokens now",
            "asterick's prompt is 1,155 tokens now. huge win",
            "an insane, massive upgrade in 8 commits",
            "just shipped 3 features",
        ] {
            assert!(humanized(hype).is_err(), "{hype}");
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
    fn the_writer_learns_his_moves_not_his_posts() {
        let prompt = writer_prompt(&Guidance::plain());
        assert!(!prompt.contains("his real posts"));
        assert!(!prompt.contains("HOW HE MAKES A POINT"));
        assert!(!prompt.contains("{{"));
        let mut guidance = Guidance::plain();
        guidance.moves = vec![crate::engine::moves::Move {
            label: "bravado".to_owned(),
            text: "I am 22\nNow building in public".to_owned(),
            said: "he states it flat and stops".to_owned(),
        }];
        let prompt = writer_prompt(&guidance);
        assert!(prompt.contains("HOW HE MAKES A POINT"));
        assert!(prompt.contains("- [bravado] \"I am 22 / Now building in public\"\n  move: he states it flat"));
    }

    #[test]
    fn the_writer_is_told_his_case_rule_and_reads_his_voice() {
        let mut guidance = Guidance::plain();
        assert!(writer_prompt(&guidance).contains("- lowercase, the way he types"));
        // His own habit: 25 of 33 originals start with a capital.
        guidance.capitals = (25, 33);
        assert!(writer_prompt(&guidance).contains("25 of his 33 posts start with a capital"));
        guidance.capitals = (10, 33);
        assert!(writer_prompt(&guidance).contains("- lowercase, the way he types"));
        guidance.style.capital = Some((Mode::Block, true));
        let prompt = writer_prompt(&guidance);
        assert!(prompt.contains("the first letter of the post is a capital"));
        assert!(!prompt.contains("{{"));
        assert!(prompt.contains("Short, plain and casual"));
    }
}
