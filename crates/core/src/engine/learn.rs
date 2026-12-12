//! One learning pass. Most of it is code over what is already stored: measure every post on his
//! account, set the style defaults his posts support, work out the lessons the numbers show and
//! tidy the learned rules. Two steps ask a model, and only when something is new: his voice
//! profile, and the study step, which compares posts that did well with ones that did not. A pass
//! never waits for a quota of decisions: with nothing new it says so and ends.

use std::collections::HashSet;
use std::fmt::Write as _;

use serde::{Deserialize, Serialize};

use super::profile::{self, ProfileError};
use super::reflect::line_refusal;
use super::voice;
use super::write::{WriteError, complete_json};
use crate::model::{CompleteError, Labelled, Lane, Message, ModelClient, Purpose};
use crate::privacy::NeverMention;
use crate::store::{OwnHandle, Pair, Store, StoreError, StudyLesson};

const STUDY: &str = include_str!("../../prompts/study.md");
const STUDY_TOKENS: u32 = 700;
const MAX_LESSONS: usize = 3;
/// A lesson must hold in this many of the pairs it was shown.
const MIN_PAIRS: usize = 2;
/// Text shown per side of a pair.
const SIDE_CHARS: usize = 280;
const ABOUT: [&str; 7] = [
    "voice", "opener", "ending", "length", "format", "context", "media",
];

/// What a pass works with.
pub struct Ctx<'a> {
    /// The router: each step asks under its own purpose.
    pub model: &'a dyn ModelClient,
    pub store: &'a Store,
    pub handle: &'a OwnHandle,
    pub lane: Lane,
    /// He asked for this pass: build a voice profile and compare posts even when neither is due.
    pub asked: bool,
}

/// What a pass did. Every count is a change that is also a line in the ledger.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Report {
    pub posts: usize,
    /// Posts that got a day's views since the last pass.
    pub new_outcomes: usize,
    /// Decisions his own posts revealed: a reply he wrote over a suggestion, or changed.
    pub decisions: usize,
    pub defaults: usize,
    pub lessons_added: usize,
    pub lessons_retired: usize,
    pub voice: bool,
    /// Pairs the study step compared; none when it was not due.
    pub pairs: Option<usize>,
    pub study_added: usize,
    pub study_confirmed: usize,
    pub rules_promoted: usize,
    pub rules_retired: usize,
    /// Steps that could not run, in plain words. The rest of the pass still ran.
    pub failed: Vec<String>,
}

impl Report {
    /// Whether anything the writer reads changed.
    #[must_use]
    pub fn changed(&self) -> bool {
        self.defaults
            + self.lessons_added
            + self.lessons_retired
            + self.study_added
            + self.rules_promoted
            + self.rules_retired
            > 0
            || self.voice
    }

    /// The pass in one or two plain sentences.
    #[must_use]
    pub fn summary(&self) -> String {
        let count =
            |n: usize, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
        let mut said = format!("Measured {}", count(self.posts, "post", "posts"));
        if self.new_outcomes > 0 {
            let _ = write!(
                said,
                ", {} with a day's views for the first time",
                self.new_outcomes
            );
        }
        let mut parts = Vec::new();
        if self.decisions > 0 {
            parts.push(count(
                self.decisions,
                "new decision found in your own posts",
                "new decisions found in your own posts",
            ));
        }
        if self.defaults > 0 {
            parts.push(count(
                self.defaults,
                "style default set from your posts",
                "style defaults set from your posts",
            ));
        }
        if self.lessons_added > 0 {
            parts.push(count(
                self.lessons_added,
                "new lesson from the numbers",
                "new lessons from the numbers",
            ));
        }
        if self.lessons_retired > 0 {
            parts.push(count(
                self.lessons_retired,
                "lesson no longer holds",
                "lessons no longer hold",
            ));
        }
        if self.voice {
            parts.push("a new description of how you write".to_owned());
        }
        if let Some(pairs) = self.pairs {
            parts.push(if self.study_added + self.study_confirmed == 0 {
                format!("compared {pairs} pairs of posts and found nothing clear")
            } else {
                format!(
                    "compared {pairs} pairs of posts: {}, {} confirmed",
                    count(self.study_added, "new lesson", "new lessons"),
                    self.study_confirmed
                )
            });
        }
        if self.rules_promoted > 0 {
            parts.push(count(
                self.rules_promoted,
                "line became a standing rule",
                "lines became standing rules",
            ));
        }
        if self.rules_retired > 0 {
            parts.push(count(self.rules_retired, "rule retired", "rules retired"));
        }
        parts.extend(self.failed.iter().cloned());
        if parts.is_empty() {
            said.push_str(". Nothing new since the last run.");
        } else {
            let _ = write!(said, ". {}.", capitalised(&parts.join("; ")));
        }
        said
    }
}

fn capitalised(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// Runs one pass. `on_step` is told what the pass is doing, for the screen. Only the database
/// failing ends a pass early: a model that cannot answer is noted and the pass goes on.
pub async fn run(
    ctx: &Ctx<'_>,
    on_step: &(dyn Fn(&'static str) + Sync),
) -> Result<Report, StoreError> {
    let store = ctx.store;
    let mut report = Report::default();

    on_step("Measuring your posts");
    let measured = store.measure_posts(ctx.handle.clone()).await?;
    report.posts = measured.posts;
    report.new_outcomes = measured.settled;
    report.decisions = measured.decisions;
    let derived = voice::derive(&store.own_samples().await?, store.emoji_verdicts().await?);
    report.defaults = store.file_style_defaults(derived).await?;
    let lessons = store.refresh_lessons().await?;
    report.lessons_added = lessons.added;
    report.lessons_retired = lessons.retired;
    let tidied = store.tidy_rules().await?;
    report.rules_promoted = tidied.promoted;
    report.rules_retired = tidied.retired;

    let never = store.never_mention().await?;
    if ctx.asked || store.voice_due().await? {
        on_step("Describing how you write");
        let model =
            Labelled::new(ctx.model, ctx.lane, "Describing how he writes").task(Purpose::Study);
        match profile::build(&model, store, &never).await {
            Ok(_) => report.voice = true,
            // Too few posts or unusable lines: the next pass tries again.
            Err(ProfileError::TooFewPosts(_) | ProfileError::TooFewLines) => {}
            Err(ProfileError::Store(error)) => return Err(error),
            Err(ProfileError::Write(error)) => {
                tracing::warn!(%error, "could not build a voice profile");
                report
                    .failed
                    .push(format!("could not describe how you write ({error})"));
            }
        }
    }

    let (new, due) = store.study_due().await?;
    if due || (ctx.asked && new > 0) {
        let pairs = store.study_pairs().await?;
        if pairs.len() >= MIN_PAIRS {
            on_step("Comparing posts that did well with ones that did not");
            let model =
                Labelled::new(ctx.model, ctx.lane, "Comparing his posts").task(Purpose::Learn);
            match study(&model, &pairs, &never).await {
                Ok(lessons) => {
                    let studied = store.apply_study(lessons, "learn route".to_owned()).await?;
                    report.pairs = Some(pairs.len());
                    report.study_added = studied.added;
                    report.study_confirmed = studied.confirmed;
                    report.rules_retired += studied.retired;
                }
                // The model is unreachable: the same pairs wait for the next pass.
                Err(error @ WriteError::Model(CompleteError::Model(_))) => {
                    tracing::warn!(%error, "the study step could not run");
                    report
                        .failed
                        .push(format!("could not compare posts ({error})"));
                }
                // Unusable output would come back the same: these pairs are done.
                Err(error) => {
                    tracing::warn!(%error, "the study step's output was unusable");
                    store
                        .apply_study(Vec::new(), "learn route".to_owned())
                        .await?;
                    report.pairs = Some(pairs.len());
                }
            }
        }
    }
    Ok(report)
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    lessons: Vec<Proposed>,
}

#[derive(Deserialize)]
struct Proposed {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    about: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    pairs: Vec<usize>,
}

/// One model call over the pairs, and code deciding what is kept: a lesson may only cite pairs it
/// was shown, must hold in two of them, and passes the same gates as any line the writer reads.
pub async fn study(
    model: &dyn ModelClient,
    pairs: &[Pair],
    never: &NeverMention,
) -> Result<Vec<StudyLesson>, WriteError> {
    let messages = [
        Message::System {
            content: STUDY.to_owned(),
        },
        Message::User {
            content: render(pairs),
        },
    ];
    let reply: Reply = complete_json(model, &messages, STUDY_TOKENS).await?;
    Ok(validate(reply.lessons, pairs, never))
}

fn render(pairs: &[Pair]) -> String {
    let clip = |text: &str| {
        text.replace('\n', " / ")
            .chars()
            .take(SIDE_CHARS)
            .collect::<String>()
    };
    let mut input = String::new();
    for (index, pair) in pairs.iter().enumerate() {
        let _ = writeln!(input, "PAIR {} ({})", index + 1, pair.kind);
        for (label, side) in [("BETTER", &pair.better), ("WORSE", &pair.worse)] {
            let under = side
                .under
                .as_deref()
                .map(|under| format!(" [answering {under}]"))
                .unwrap_or_default();
            let _ = writeln!(
                input,
                "{label} ({}){under}: {}",
                side.note,
                clip(&side.text)
            );
        }
        input.push('\n');
    }
    input
}

fn validate(proposed: Vec<Proposed>, pairs: &[Pair], never: &NeverMention) -> Vec<StudyLesson> {
    proposed
        .into_iter()
        .filter_map(|lesson| {
            let text = lesson.text.trim().to_owned();
            // Pair numbers start at 1; only pairs of the lesson's own kind count.
            let cited: HashSet<usize> = lesson
                .pairs
                .iter()
                .filter_map(|number| number.checked_sub(1))
                .filter(|index| {
                    pairs
                        .get(*index)
                        .is_some_and(|pair| pair.kind == lesson.kind)
                })
                .collect();
            if cited.len() < MIN_PAIRS
                || !ABOUT.contains(&lesson.about.as_str())
                || line_refusal(&text, never).is_some()
            {
                tracing::info!(text, "dropped a study lesson at the gates");
                return None;
            }
            let sides = || {
                cited
                    .iter()
                    .flat_map(|index| [&pairs[*index].better, &pairs[*index].worse])
            };
            let mut posts: Vec<String> = sides().filter_map(|side| side.post_id.clone()).collect();
            let mut events: Vec<i64> = sides().filter_map(|side| side.event_id).collect();
            posts.sort_unstable();
            posts.dedup();
            events.sort_unstable();
            events.dedup();
            Some(StudyLesson {
                kind: lesson.kind,
                about: lesson.about,
                text,
                posts,
                events,
            })
        })
        .take(MAX_LESSONS)
        .collect()
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};
    use crate::store::Side;

    fn side(text: &str, post: &str) -> Side {
        Side {
            text: text.to_owned(),
            under: None,
            note: "80 views; he wrote it".to_owned(),
            post_id: Some(post.to_owned()),
            event_id: None,
        }
    }

    fn pairs() -> Vec<Pair> {
        (0..3)
            .map(|n| Pair {
                kind: if n < 2 { "reply" } else { "original" }.to_owned(),
                better: side("Wadu heck", &format!("top{n}")),
                worse: side("a long careful explanation", &format!("low{n}")),
            })
            .collect()
    }

    fn proposed(kind: &str, about: &str, text: &str, pairs: &[usize]) -> Proposed {
        Proposed {
            kind: kind.to_owned(),
            about: about.to_owned(),
            text: text.to_owned(),
            pairs: pairs.to_vec(),
        }
    }

    #[test]
    fn a_lesson_needs_two_pairs_of_its_kind_and_passes_the_gates() {
        let kept = validate(
            vec![
                proposed("reply", "length", "react in under ten words", &[1, 2]),
                // One pair only, a pair that was never shown, and a pair of another kind.
                proposed("reply", "length", "keep it to one line", &[1]),
                proposed("reply", "length", "keep it to one line", &[1, 9]),
                proposed("reply", "length", "keep it to one line", &[1, 3]),
                // The gates every line passes.
                proposed("reply", "voice", "tag @someone big", &[1, 2]),
                proposed("reply", "voice", "make up a number for effect", &[1, 2]),
                proposed("reply", "topic", "write about gaming", &[1, 2]),
            ],
            &pairs(),
            &NeverMention::default(),
        );
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].text, "react in under ten words");
        assert_eq!(kept[0].posts, ["low0", "low1", "top0", "top1"]);
    }

    #[test]
    fn the_model_reads_each_pair_with_what_is_known_about_it() {
        let input = render(&pairs());
        assert!(input.starts_with(
            "PAIR 1 (reply)\nBETTER (80 views; he wrote it): Wadu heck\nWORSE (80 views; he wrote it): a long"
        ));
        assert!(input.contains("PAIR 3 (original)"));
    }

    /// Answers the voice profile with nothing usable and the study step with one lesson.
    struct Teacher;

    #[async_trait]
    impl ModelClient for Teacher {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let reply = if request.messages[0]
                .text()
                .starts_with("You study what works")
            {
                r#"{"lessons": [{"kind": "reply", "about": "length",
                    "text": "react in under ten words", "pairs": [1, 2]}]}"#
            } else {
                r#"{"lines": []}"#
            };
            Ok(Box::pin(stream::iter([
                Ok(ChatEvent::TextDelta(reply.to_owned())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ])))
        }
    }

    #[tokio::test]
    async fn a_pass_learns_from_his_posts_alone_and_the_next_one_has_nothing_new() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        let handle: OwnHandle = "me".into();
        let ctx = Ctx {
            model: &Teacher,
            store: &store,
            handle: &handle,
            lane: Lane::Background,
            asked: false,
        };
        // No decision was ever made on a draft, and the pass still learns.
        let first = run(&ctx, &|_| {}).await.unwrap();
        assert_eq!(first.posts, 8);
        assert_eq!((first.pairs, first.study_added), (Some(2), 1));
        assert!(first.defaults > 0);
        assert!(first.changed());
        let learned = store.learned_prompt("reply", "other").await.unwrap();
        assert!(learned.text.contains("react in under ten words"));

        let second = run(&ctx, &|_| {}).await.unwrap();
        assert!(!second.changed());
        assert_eq!(second.pairs, None);
        assert_eq!(
            second.summary(),
            "Measured 8 posts. Nothing new since the last run."
        );
    }

    #[test]
    fn the_summary_says_what_changed_in_plain_words() {
        let report = Report {
            posts: 61,
            new_outcomes: 3,
            lessons_added: 1,
            pairs: Some(6),
            study_added: 2,
            study_confirmed: 1,
            ..Report::default()
        };
        assert_eq!(
            report.summary(),
            "Measured 61 posts, 3 with a day's views for the first time. 1 new lesson from the \
             numbers; compared 6 pairs of posts: 2 new lessons, 1 confirmed."
        );
    }
}
