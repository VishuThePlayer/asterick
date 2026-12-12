//! One story in, reviewed drafts out: gather, write, check, review, revise, store.
//!
//! Each model call's result is stored before the next starts, so a crash loses at most the call
//! in flight. Nothing here approves or publishes: drafts are stored as `proposed`.

use serde::Serialize;

use super::checks::{self, Style};
use super::dedupe::Corpus;
use super::editor;
use super::guidance::Guidance;
use super::material;
use super::media;
use super::news;
use super::rank;
use super::review::{self, MEDIA_GATE, Review, ReviewError};
use super::seen;
use super::verify;
use super::voice;
use super::write::{self, Media, MediaKind, Version, WriteError, Written};
use crate::engine::project::Ask;
use crate::model::{CompleteError, ModelClient, Purpose};
use crate::privacy::{self, NeverMention};
use crate::shiplog;
use crate::skills::SkillLibrary;
use crate::store::{
    CandidateState, DraftContext, DraftId, EngineDraft, Made, MediaFile, Store, StoreError,
};
use crate::trace::{self, Kind, Line, State};
use crate::xlab::verify::tokens;
use chrono::{TimeDelta, Utc};
use futures_util::{StreamExt, stream};

/// Drafts kept per story: the best (revised) version and the runner-up.
const KEPT: usize = 2;
/// A draft at or above this is left as written; below it the reviewer's fix is applied once.
/// A post about his own work must score this to be considered at all; a day with none gets none.
const PROJECT_MIN_SCORE: f64 = 8.5;
const READY_SCORE: f64 = 8.5;
/// Drafts below this are not worth the user's time and are not stored.
const MIN_SCORE: f64 = 6.5;
/// Write rounds per story: a rejected story is written twice more (the user's rule, 2026-12-12),
/// each round told why the one before fell short.
const ROUNDS: u32 = 3;
const GIF_MAX_CHARS: usize = 120;
const STORY_CANDIDATES: usize = 100;
/// Stored posts a draft is compared with for copied wording.
const COPY_WINDOW: TimeDelta = TimeDelta::days(30);
/// Posts read this recently make up the format library the writer is shown.
const FORMAT_WINDOW: TimeDelta = TimeDelta::days(30);

#[derive(Debug, Serialize)]
pub struct Report {
    pub story_id: i64,
    pub angle: Option<String>,
    /// The writer's plain-words thinking of the last round.
    pub reasoning: Option<String>,
    pub skipped: Option<String>,
    pub drafts: Vec<DraftId>,
    pub rejected: Vec<Rejected>,
}

impl Report {
    fn empty(story_id: i64) -> Self {
        Self {
            story_id,
            angle: None,
            reasoning: None,
            skipped: None,
            drafts: Vec::new(),
            rejected: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Rejected {
    pub text: String,
    pub reason: String,
}

#[derive(Debug, thiserror::Error)]
pub enum PipelineError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("writer failed: {0}")]
    Write(#[from] WriteError),
    #[error("reviewer failed: {0}")]
    Review(#[from] ReviewError),
    #[error("no unprocessed story left in the last 48 hours")]
    NothingToDo,
    #[error("story {0} has no news items")]
    EmptyStory(i64),
    #[error("story {0} is not an X post, so there is nothing to quote")]
    NotAnXPost(i64),
}

/// Drafts the highest-ranked stories the engine has not handled yet: one when the post route
/// starts with the local model, which writes one story at a time, and several at once when it
/// starts in the cloud. A story that fails does not stop the others; when every one fails, the
/// first error is returned.
pub async fn draft_next(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
) -> Result<Vec<Report>, PipelineError> {
    let mut stories: Vec<_> = store
        .recent_stories(STORY_CANDIDATES)
        .await?
        .into_iter()
        .filter(|story| story.processed_at.is_none() && rank::worth_attempting(story))
        .collect();
    if stories.is_empty() {
        return Err(PipelineError::NothingToDo);
    }
    stories.sort_by(|left, right| rank::score(right).total_cmp(&rank::score(left)));
    let at_once = model.parallel(Purpose::Post);
    let drafting: Vec<_> = stories
        .iter()
        .take(at_once)
        .map(|story| draft_story(model, http, store, skills, story.id))
        .collect();
    let results: Vec<Result<Report, PipelineError>> = stream::iter(drafting)
        .buffer_unordered(at_once)
        .collect()
        .await;
    let mut reports = Vec::new();
    let mut first_error = None;
    for result in results {
        match result {
            Ok(report) => reports.push(report),
            Err(error) => {
                tracing::warn!(%error, "a story could not be drafted");
                first_error.get_or_insert(error);
            }
        }
    }
    match first_error {
        Some(error) if reports.is_empty() => Err(error),
        _ => Ok(reports),
    }
}

/// Drafts posts that quote a story's X post. The same pipeline as any story from an X source,
/// which already writes for a reply or quote beside the post: the user picks Quote when sending.
pub async fn draft_quote(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    story_id: i64,
) -> Result<Report, PipelineError> {
    ensure_quotable(store, story_id).await?;
    draft_story(model, http, store, skills, story_id).await
}

/// A story can be quoted when its first source is an X post.
pub async fn ensure_quotable(store: &Store, story_id: i64) -> Result<(), PipelineError> {
    let items = store.story_items(story_id).await?;
    if items.is_empty() {
        return Err(PipelineError::EmptyStory(story_id));
    }
    if items
        .first()
        .is_some_and(|item| material::is_x_post(&item.url))
    {
        Ok(())
    } else {
        Err(PipelineError::NotAnXPost(story_id))
    }
}

/// Drafts quotes of a post the reply loop found: the stored post becomes a story, as a post from
/// an X news source does, and goes through the same pipeline. Reads nothing from X.
pub async fn draft_candidate_quote(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    post_id: &str,
) -> Result<Report, PipelineError> {
    let post = store
        .candidate_post(post_id.to_owned())
        .await?
        .ok_or_else(|| StoreError::Invalid("that post is no longer in the list".into()))?;
    // The pictures are described now, so the drafts react to what the post shows.
    let seen = seen::look(model, http, store, &post).await;
    let item = news::x_item(
        &format!("https://x.com/{}", post.handle),
        &post,
        &seen,
        Utc::now(),
    );
    let (url, summary) = (item.url.clone(), item.summary.clone());
    store.record_news(vec![item]).await?;
    store.set_news_summary(url.clone(), summary).await?;
    let story_id = store
        .story_for_url(url)
        .await?
        .ok_or_else(|| StoreError::Invalid("the post was too old to draft from".into()))?;
    let report = draft_quote(model, http, store, skills, story_id).await?;
    store
        .set_candidate_state(post_id.to_owned(), CandidateState::Quoted)
        .await?;
    Ok(report)
}

pub async fn draft_story(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    story_id: i64,
) -> Result<Report, PipelineError> {
    let result = run(model, http, store, skills, story_id, None).await;
    if let Err(error) = &result
        && error.is_bad_output()
    {
        // The model cannot handle this story; do not pick it again on every run.
        store
            .mark_story_processed(story_id, Some(error.to_string()))
            .await?;
    }
    result
}

impl PipelineError {
    /// The model answered but its output was unusable, as opposed to being unreachable.
    fn is_bad_output(&self) -> bool {
        let write = match self {
            Self::Write(error) | Self::Review(ReviewError::Write(error)) => error,
            Self::Review(ReviewError::WrongDrafts | ReviewError::OutOfRange) => return true,
            Self::Store(_) | Self::NothingToDo | Self::EmptyStory(_) | Self::NotAnXPost(_) => {
                return false;
            }
        };
        !matches!(write, WriteError::Model(CompleteError::Model(_)))
    }
}

/// Writes one story, recording the work under `story:{id}`.
async fn run(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    story_id: i64,
    retry: Option<&project::RetryRun>,
) -> Result<Report, PipelineError> {
    let work = write_story(model, http, store, skills, story_id, retry);
    trace::scope(store, format!("story:{story_id}"), work).await
}

async fn write_story(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    story_id: i64,
    retry: Option<&project::RetryRun>,
) -> Result<Report, PipelineError> {
    let items = store.story_items(story_id).await?;
    if items.is_empty() {
        return Err(PipelineError::EmptyStory(story_id));
    }
    let material = material::gather(http, &items).await;
    if !material.has_article {
        let note = "the article could not be read, and headlines alone invite made-up details";
        store
            .mark_story_processed(story_id, Some(note.to_owned()))
            .await?;
        return Ok(Report {
            skipped: Some(note.to_owned()),
            ..Report::empty(story_id)
        });
    }
    let standalone = !material.from_x;
    let (made, original) = made_context(store, story_id, &material).await?;
    let corpus = copy_corpus(store, &items, &material, original.clone()).await?;
    let material_episode = material.episode;
    let mut playbook = skills.playbooks(material.skills());
    playbook.push_str(&project_examples(material_episode, made.as_ref()));
    let source = material.text;
    // A story that is an X post is answered like one; any other starts a post of his own.
    let kind = if material.from_x { "quote" } else { "original" };
    let topic = voice::topic_of(&source);
    let mut learned = store.learned_prompt(kind, topic).await?;
    learned.text = with_formats(store, &learned.text, &source).await?;
    let guidance = Guidance::load(store, kind, topic, &[])
        .await?
        .with_voice_lines(store, &source)
        .await?;
    let never = store.never_mention().await?;
    let context = guidance.context(learned.rule_ids.clone(), &write::writer_prompt(&guidance));
    let asked = project::ask_data(store, made.as_ref(), retry).await?;
    let writing = Writing {
        ask: asked.ask(),
        retry: retry.map(|run| (run.id, run.round)),
        source: &source,
        playbook: &playbook,
        learned: &learned.text,
        standalone,
        never: &never,
        guidance: &guidance,
        context: &context,
        original: original.as_deref(),
        tag: made
            .as_ref()
            .filter(|made| made.kind == "remix")
            .map(|_| "remix"),
        attach: made.as_ref().and_then(|made| made.media.first()),
        // A planned project story sets these per version; nothing else is held back for a picture.
        needs_picture: false,
        text_only: false,
        own_work: (material_episode && made.as_ref().is_none_or(|made| made.kind != "remix"))
            .then_some(items[0].title.as_str()),
    };
    let mut report = Report::empty(story_id);
    // A story made from one of his projects is planned first, and every version is kept.
    if project::took(model, store, &corpus, &writing, made.as_ref(), &mut report).await? {
        return Ok(report);
    }
    if retry.is_some() {
        // Only a story made from one of his projects is planned, so only one can be retried.
        return Err(PipelineError::NothingToDo);
    }
    news_rounds(model, store, &corpus, &writing, report).await
}

/// The rounds for a story that is not planned: write, check and review, then keep the best.
async fn news_rounds(
    model: &dyn ModelClient,
    store: &Store,
    corpus: &Corpus,
    writing: &Writing<'_>,
    mut report: Report,
) -> Result<Report, PipelineError> {
    let story_id = report.story_id;
    let mut feedback = String::new();
    let mut editor_note = None;
    let rounds = rounds_for(writing);
    for round in 1..=rounds {
        trace::round(round);
        let ranked = match attempt(model, writing, &feedback, &mut report).await? {
            Attempt::Skipped(reason) => {
                store
                    .mark_story_processed(story_id, Some(reason.clone()))
                    .await?;
                report.skipped = Some(reason);
                return Ok(report);
            }
            Attempt::Ranked(ranked) => ranked,
        };
        let good: Vec<_> = ranked
            .iter()
            .filter(|(_, _, total)| *total >= MIN_SCORE)
            .collect();
        if good.is_empty() && round < rounds {
            feedback = retry_feedback(&ranked, &report.rejected);
            continue;
        }
        let refused = keep_ranked(model, store, corpus, writing, &good, &mut report).await?;
        if let Some(why) = refused {
            if report.drafts.is_empty() && round < rounds {
                feedback = format!(
                    "A strict editor turned down every candidate: {why}\n{}",
                    retry_feedback(&ranked, &report.rejected)
                );
                continue;
            }
            editor_note = Some(why);
        }
        break;
    }

    let note = report.drafts.is_empty().then(|| {
        editor_note
            .unwrap_or_else(|| format!("nothing scored {MIN_SCORE} or more after {ROUNDS} rounds"))
    });
    report.skipped.clone_from(&note);
    store.mark_story_processed(story_id, note).await?;
    Ok(report)
}

/// Write rounds for a story: a post about his own work gets fewer, slower, stricter rounds.
fn rounds_for(writing: &Writing<'_>) -> u32 {
    if writing.own_work.is_some() {
        2
    } else {
        ROUNDS
    }
}

/// What the strict editor said about the post it picked, in plain words.
#[derive(Debug, Default, Clone)]
struct Editor {
    reasoning: String,
    critique: String,
    /// A line on each candidate it read, in order.
    reasons: Vec<String>,
}

/// The strict editor turned every candidate down.
#[derive(Debug)]
struct Refused {
    why: String,
    /// Why each candidate failed, in order, when the editor said.
    reasons: Vec<String>,
}

/// Claude's thinking behind a draft, kept with it so the Build in public tab can show it.
struct Thought<'a> {
    angle: Option<&'a str>,
    reasoning: &'a str,
    editor: Editor,
}

/// Stores the drafts of a round. A news or X story keeps its best two. A post about his own work
/// keeps one at most, and only when it clears the project bar and a strict editor, which picks
/// one with edits or turns them all down; a day with nothing good gets no post. Returns why
/// nothing was kept, when the editor or the bar refused.
async fn keep_ranked(
    model: &dyn ModelClient,
    store: &Store,
    corpus: &Corpus,
    writing: &Writing<'_>,
    good: &[&(Version, Review, f64)],
    report: &mut Report,
) -> Result<Option<String>, PipelineError> {
    let story_id = report.story_id;
    let angle = report.angle.clone();
    let reasoning = report.reasoning.clone().unwrap_or_default();
    let mut thought = Thought {
        angle: angle.as_deref(),
        reasoning: &reasoning,
        editor: Editor::default(),
    };
    if writing.own_work.is_none() {
        for (version, review, total) in good.iter().map(|entry| &**entry) {
            if report.drafts.len() == KEPT {
                break;
            }
            // Only the best stored draft gets the reviewer's fix applied.
            let rank = report.drafts.len();
            if let Some(id) = keep(
                model,
                store,
                corpus,
                writing,
                (story_id, rank),
                (version.clone(), review, *total),
                &thought,
            )
            .await?
            {
                report.drafts.push(id);
            }
        }
        return Ok(None);
    }
    let bar: Vec<&(Version, Review, f64)> = good
        .iter()
        .copied()
        .filter(|(_, _, total)| *total >= PROJECT_MIN_SCORE)
        .take(3)
        .collect();
    if bar.is_empty() {
        return Ok(Some(format!(
            "nothing scored {PROJECT_MIN_SCORE} or more: a project post has to be very good"
        )));
    }
    let texts: Vec<&str> = bar
        .iter()
        .map(|(version, ..)| version.text.as_str())
        .collect();
    let picture = writing
        .attach
        .map(|file| format!("{}: {}", file.kind, file.why));
    let (index, said) = match ask_editor(
        model,
        store,
        story_id,
        writing.source,
        &texts,
        (picture.as_deref(), ""),
    )
    .await?
    {
        Ok(chosen) => chosen,
        Err(refused) => return Ok(Some(refused.why)),
    };
    let critique = said.critique.clone();
    thought.editor = said;
    let (version, review, total) = bar[index];
    let mut review = review.clone();
    review.fix = critique;
    if let Some(id) = keep(
        model,
        store,
        corpus,
        writing,
        (story_id, 0),
        (version.clone(), &review, *total),
        &thought,
    )
    .await?
    {
        report.drafts.push(id);
        return Ok(None);
    }
    Ok(Some(
        "the chosen post failed a final check or had no picture to show".to_owned(),
    ))
}

/// The strict editor's step: the candidate it picks with what it said, or why it turned them
/// all down. Both are kept for the Build in public tab.
async fn ask_editor(
    model: &dyn ModelClient,
    store: &Store,
    story_id: i64,
    source: &str,
    texts: &[&str],
    (picture, note): (Option<&str>, &str),
) -> Result<Result<(usize, Editor), Refused>, PipelineError> {
    let step = trace::begin(Kind::Review).await;
    let decision = editor::decide(model, source, texts, picture, note).await;
    Ok(match decision {
        Ok(editor::Decision::Pick {
            index,
            critique,
            reasoning,
            reasons,
        }) => {
            store
                .record_verdict(story_id, true, reasoning.clone(), critique.clone())
                .await?;
            step.end(
                State::Ok,
                format!("The strict editor picked candidate {index}"),
                None,
                vec![Line::new(None, "edits", critique.clone())],
            )
            .await;
            Ok((
                index,
                Editor {
                    reasoning,
                    critique,
                    reasons,
                },
            ))
        }
        Ok(editor::Decision::Reject {
            why,
            reasoning,
            reasons,
        }) => {
            store
                .record_verdict(story_id, false, reasoning, why.clone())
                .await?;
            step.end(
                State::Failed,
                format!("The strict editor turned them all down: {why}"),
                Some("editor"),
                vec![],
            )
            .await;
            Err(Refused { why, reasons })
        }
        Err(error) => {
            step.end(
                State::Failed,
                "The strict editor could not run",
                None,
                vec![],
            )
            .await;
            Err(Refused {
                why: format!("the editor could not run: {error}"),
                reasons: Vec::new(),
            })
        }
    })
}

/// How his project posts were written before, as worked examples, for a story about his own work
/// (never for a remix).
fn project_examples(episode: bool, made: Option<&Made>) -> String {
    if !episode || made.is_some_and(|made| made.kind == "remix") {
        return String::new();
    }
    shiplog::playbook::published().map_or_else(String::new, shiplog::playbook::examples)
}

/// A story made from his own work, with the post it rewrites or borrows from. Its material is
/// put on the timeline as a Read step: each fact and each file of his a post may show.
async fn made_context(
    store: &Store,
    story_id: i64,
    material: &material::Material,
) -> Result<(Option<Made>, Option<String>), PipelineError> {
    let made = store.made_for_story(story_id).await?;
    if material.episode {
        let media = made
            .as_ref()
            .map(|made| made.media.as_slice())
            .unwrap_or_default();
        shiplog::material_step(&material.text, media).await;
    }
    let original = match made.as_ref().and_then(|made| made.source_post_id.clone()) {
        Some(id) => store.stored_post(id).await?.map(|post| post.text),
        None => None,
    };
    Ok((made, original))
}

/// What a draft may not copy: his recent posts, the post a quote answers, and the post an encore
/// rewrites or a remix borrows from.
async fn copy_corpus(
    store: &Store,
    items: &[material::SourceItem],
    material: &material::Material,
    original: Option<String>,
) -> Result<Corpus, StoreError> {
    let source_post = items
        .first()
        .filter(|_| material.from_x)
        .map(|post| post.summary.clone());
    let mut known = store.recent_post_texts(COPY_WINDOW).await?;
    known.extend(source_post.map(|text| ("the source post".to_owned(), text)));
    known.extend(original.map(|text| ("the original post".to_owned(), text)));
    Ok(Corpus::new(
        known
            .iter()
            .map(|(label, text)| (label.as_str(), text.as_str())),
    ))
}

/// What he has been taught, and the shapes working on his feed for posts on this topic: shape
/// only, never words.
async fn with_formats(store: &Store, learned: &str, source: &str) -> Result<String, StoreError> {
    let library =
        shiplog::formats::library(&store.format_samples(Utc::now() - FORMAT_WINDOW).await?);
    let formats = shiplog::formats::prompt_for(&library, shiplog::formats::topic_of(source));
    Ok(if formats.is_empty() {
        learned.to_owned()
    } else {
        [learned.trim_end(), "\n\n", &formats].concat()
    })
}

/// Whether a draft copies the post an encore rewrites or a remix borrows from; a Checks step says
/// so when it does.
async fn copies_original(writing: &Writing<'_>, text: &str) -> bool {
    let Some(why) = writing
        .original
        .and_then(|original| shiplog::guard::copies(text, original))
    else {
        return false;
    };
    let step = trace::begin(Kind::Checks).await;
    step.end(
        State::Failed,
        format!("Failed the copy guard: {why}"),
        Some("not_a_copy"),
        vec![Line::new(Some(false), "dropped", text.to_owned())],
    )
    .await;
    true
}

/// What one story's writing, checking and reviewing share.
#[derive(Clone, Copy)]
struct Writing<'a> {
    source: &'a str,
    /// The skills the writer follows.
    playbook: &'a str,
    learned: &'a str,
    /// The story is not an X post, so the reviewer judges it without a post to react to.
    standalone: bool,
    never: &'a NeverMention,
    /// His voice and his best posts.
    guidance: &'a Guidance,
    /// What the drafts were shown, stored beside each one.
    context: &'a DraftContext,
    /// The post an encore rewrites or a remix borrows from: its wording must not come back.
    original: Option<&'a str>,
    /// The format the learner files the drafts under, in place of the writer's (`remix`).
    tag: Option<&'static str>,
    /// A file of his own the drafts carry.
    attach: Option<&'a MediaFile>,
    /// A post about his own work: kept drafts go in the playbook, and its examples were shown.
    own_work: Option<&'a str>,
    /// The plan said this post's content has to be seen (a UI, a chart, a number on a screen):
    /// without a picture it is not kept. A text-only post is fine otherwise.
    needs_picture: bool,
    /// The plan said the words are enough: no picture is looked for.
    text_only: bool,
    /// How the post introduces itself, and his note when he asked for a retry.
    ask: Ask<'a>,
    /// The retry this writing is, by id and round.
    retry: Option<(i64, u32)>,
}

enum Attempt {
    Skipped(String),
    /// Versions that passed the house rules and the reviewer's gates, best first.
    Ranked(Vec<(Version, Review, f64)>),
}

/// One write, check and review round.
async fn attempt(
    model: &dyn ModelClient,
    writing: &Writing<'_>,
    feedback: &str,
    report: &mut Report,
) -> Result<Attempt, PipelineError> {
    let Writing {
        source,
        standalone,
        never,
        guidance,
        ..
    } = *writing;
    let versions = match write_step(model, writing, feedback).await? {
        Written::Skipped(reason) => return Ok(Attempt::Skipped(reason)),
        Written::Versions {
            angle,
            reasoning,
            versions,
        } => {
            report.angle = Some(angle);
            report.reasoning = Some(reasoning);
            versions
        }
    };
    let step = trace::begin(Kind::Checks).await;
    let dropped = report.rejected.len();
    let written = versions.len();
    let passing = keep_passing(
        versions,
        source,
        never,
        guidance.style,
        standalone,
        &mut report.rejected,
    );
    let lines = report.rejected[dropped..]
        .iter()
        .map(|item| Line::new(Some(false), item.reason.clone(), item.text.clone()))
        .collect();
    if passing.is_empty() {
        step.end(
            State::Failed,
            "Every version broke your rules",
            Some("house_rules"),
            lines,
        )
        .await;
        return Ok(Attempt::Ranked(Vec::new()));
    }
    step.end(
        State::Ok,
        format!("{} of {written} versions passed your rules", passing.len()),
        None,
        lines,
    )
    .await;
    // The editor's marks order a story's versions and drop the weakest. They are a check here;
    // the Review step is the reviewer's, at the posts gate (`autopilot::posts`).
    let step = trace::begin(Kind::Checks).await;
    let reviews = match review::review(model, source, &passing, guidance).await {
        Ok(reviews) => reviews,
        Err(error) => {
            step.end(State::Failed, "The editor could not run", None, vec![])
                .await;
            return Err(error.into());
        }
    };
    let mut ranked = Vec::new();
    for (index, version) in passing.into_iter().enumerate() {
        let Some(review) = reviews.iter().find(|review| review.index == index).cloned() else {
            report.rejected.push(Rejected {
                text: version.text,
                reason: "reviewer skipped it".to_owned(),
            });
            continue;
        };
        if !review.spelling.trim().is_empty() {
            report.rejected.push(Rejected {
                reason: format!("spelling: {}", review.spelling.trim()),
                text: version.text,
            });
            continue;
        }
        match review.scores.total(standalone) {
            Some(total) => ranked.push((version, review, total)),
            None => report.rejected.push(Rejected {
                text: version.text,
                reason: format!("reviewer gate: {}", review.scores),
            }),
        }
    }
    ranked.sort_by(|left, right| right.2.total_cmp(&left.2));
    end_editor(step, &ranked).await;
    Ok(Attempt::Ranked(ranked))
}

/// The writer, as one step.
async fn write_step(
    model: &dyn ModelClient,
    writing: &Writing<'_>,
    feedback: &str,
) -> Result<Written, PipelineError> {
    let Writing {
        source,
        playbook,
        learned,
        guidance,
        ..
    } = *writing;
    let step = trace::begin(Kind::Writer).await;
    match write::write(model, source, playbook, learned, feedback, guidance).await {
        Ok(Written::Skipped(reason)) => {
            step.end(
                State::Skipped,
                format!("Did not write: {reason}"),
                None,
                vec![],
            )
            .await;
            Ok(Written::Skipped(reason))
        }
        Ok(Written::Versions {
            angle,
            reasoning,
            versions,
        }) => {
            let lines = versions
                .iter()
                .map(|version| Line::new(None, "version", version.text.clone()))
                .collect();
            step.end(
                State::Ok,
                format!("Wrote {} versions", versions.len()),
                None,
                lines,
            )
            .await;
            Ok(Written::Versions {
                angle,
                reasoning,
                versions,
            })
        }
        Err(error) => {
            step.end(
                State::Failed,
                format!("The writer could not run: {error}"),
                None,
                vec![],
            )
            .await;
            Err(error.into())
        }
    }
}

/// Ends the reviewer's step: each version's total, and whether any reached the bar.
async fn end_editor(step: trace::Step, ranked: &[(Version, Review, f64)]) {
    let lines = ranked
        .iter()
        .map(|(version, _, total)| {
            Line::new(
                Some(*total >= MIN_SCORE),
                format!("{total:.1}"),
                version.text.clone(),
            )
        })
        .collect();
    match ranked.first() {
        Some((_, _, best)) if *best >= MIN_SCORE => {
            step.end(
                State::Ok,
                format!("The editor marked the best version {best:.1} of 10"),
                None,
                lines,
            )
            .await;
        }
        _ => {
            step.end(
                State::Failed,
                format!("The editor marked no version {MIN_SCORE} or more"),
                Some("score"),
                lines,
            )
            .await;
        }
    }
}

/// What the writer is told before its second try: the rejected texts with reasons and the
/// reviewer's verdicts, so it changes approach instead of rewording.
fn retry_feedback(ranked: &[(Version, Review, f64)], rejected: &[Rejected]) -> String {
    let mut feedback = String::from(
        "Your previous posts for this story were not good enough. Do not reuse their wording. \
         Find a more surprising detail in the source, and make each post sharper.\n",
    );
    for item in rejected {
        feedback.push_str(&["- rejected (", &item.reason, "): ", &item.text, "\n"].concat());
    }
    for (version, review, total) in ranked {
        let line = format!(
            "- scored {total:.1}/10, editor said \"{}\": {}\n",
            review.fix, version.text
        );
        feedback.push_str(&line);
    }
    feedback
}

/// Stores a draft that cleared the bar. The best one gets the reviewer's fix applied once unless
/// it is already strong; media survives only when the reviewer called it a banger.
async fn keep(
    model: &dyn ModelClient,
    store: &Store,
    corpus: &Corpus,
    writing: &Writing<'_>,
    (story_id, rank): (i64, usize),
    (version, review, total): (Version, &Review, f64),
    thought: &Thought<'_>,
) -> Result<Option<DraftId>, PipelineError> {
    let Writing {
        source,
        never,
        guidance,
        context,
        ..
    } = *writing;
    // A post about his own work is always revised once with the editor's critique.
    let revise = rank == 0
        && !review.fix.trim().is_empty()
        && (writing.own_work.is_some() || total < READY_SCORE);
    let (version, applied) = if revise {
        improve(model, source, never, guidance, version, &review.fix).await
    } else {
        (version, false)
    };
    if let Some(post) = corpus.copied_from(&version.text) {
        tracing::info!(post, "dropped a draft that copies a stored post");
        return Ok(None);
    }
    if copies_original(writing, &version.text).await {
        return Ok(None);
    }
    // The card shows the reviewer's suggestion only when it is still a suggestion.
    let note = if applied || already_said(&version.text, &review.fix) {
        String::new()
    } else {
        review.fix.clone()
    };
    if !claims_hold(model, source, &version.text).await {
        return Ok(None);
    }
    let Some(media) = chosen_media(model, &version, review).await else {
        return Ok(None);
    };
    // A measured post gets a picture that shows its number, when one exists, unless the plan
    // said its words are enough. A post whose content has to be seen is not kept without one.
    let proof = if writing.attach.is_none() && !writing.text_only && version.format == "measured" {
        shiplog::proof::find(store, &format!("proof-{story_id}"), &version.text).await
    } else {
        None
    };
    if writing.needs_picture
        && writing.attach.is_none()
        && proof.is_none()
        && version.format != "question"
    {
        tracing::info!("dropped a project post that needs a picture and has none");
        return Ok(None);
    }
    let (final_text, written_format) = (version.text.clone(), version.format.clone());
    let id = store
        .save_engine_draft(EngineDraft {
            story_id,
            text: version.text,
            format: writing.tag.map_or(version.format, str::to_owned),
            score: total,
            scores: review.scores,
            review_note: note,
            media,
        })
        .await?;
    store.record_draft_context(id, context.clone()).await?;
    store
        .set_draft_thinking(
            id,
            thought.reasoning.to_owned(),
            thought.editor.reasoning.clone(),
            thought.editor.critique.clone(),
        )
        .await?;
    if let Some(file) = writing.attach {
        store.set_draft_file(id, Some(file.path.clone())).await?;
    }
    if writing.attach.is_none()
        && let Some(file) = &proof
    {
        store.set_draft_file(id, Some(file.path.clone())).await?;
    }
    if let Some(title) = writing.own_work {
        record_in_playbook(
            writing,
            title,
            (id, &final_text, &written_format),
            proof.as_ref().or(writing.attach),
            (thought.angle.unwrap_or_default(), review, total),
        );
    }
    Ok(Some(id))
}

/// Verifies the draft's claims against the source again. A claim the source does not back, or a
/// check that could not run, fails it: unverifiable is not verified.
async fn claims_hold(model: &dyn ModelClient, source: &str, text: &str) -> bool {
    let step = trace::begin(Kind::Checks).await;
    match verify::unsupported_claim(model, source, text).await {
        Ok(None) => {
            step.end(
                State::Ok,
                "Every claim is backed by the source",
                None,
                vec![],
            )
            .await;
            true
        }
        Ok(Some(claim)) => {
            tracing::info!(
                claim,
                "dropped a draft whose claim the source does not support"
            );
            step.end(
                State::Failed,
                format!("Failed: \"{claim}\" is not in the source"),
                Some("claims_verified"),
                vec![Line::new(Some(false), "dropped", text.to_owned())],
            )
            .await;
            false
        }
        Err(error) => {
            tracing::warn!(%error, "claim verification failed");
            step.end(State::Failed, "The claim check could not run", None, vec![])
                .await;
            false
        }
    }
}

/// The media a draft carries: a GIF for a setup that needs one, an image or video the reviewer
/// rated, otherwise none. `None` when the draft needs a GIF and none fits: it is dropped.
async fn chosen_media(
    model: &dyn ModelClient,
    version: &Version,
    review: &Review,
) -> Option<Media> {
    if !gif_can_land(version) {
        return Some(match version.media.kind {
            MediaKind::Image | MediaKind::Video if review.scores.media >= MEDIA_GATE => {
                version.media.clone()
            }
            _ => Media::NONE,
        });
    }
    if version.media.kind == MediaKind::Gif
        && review.scores.media >= MEDIA_GATE
        && write::known_gif(&version.media.query)
    {
        return Some(version.media.clone());
    }
    match media::choose_gif(model, &version.text).await {
        Ok(gif) => gif,
        Err(error) => {
            tracing::debug!(%error, "media editor failed");
            None
        }
    }
}

/// Adds a kept post about his own work to the playbook of how Claude wrote them, once the
/// playbook is on. A failed write is logged, never fatal.
fn record_in_playbook(
    writing: &Writing<'_>,
    title: &str,
    (draft, text, format): (DraftId, &str, &str),
    picture: Option<&MediaFile>,
    (angle, review, total): (&str, &Review, f64),
) {
    let Some(path) = shiplog::playbook::published() else {
        return;
    };
    let facts: String = writing
        .source
        .lines()
        .filter(|line| line.starts_with("- "))
        .collect::<Vec<_>>()
        .join("\n");
    let picture = picture.map(|file| format!("{}: {}", file.kind, file.why));
    let checks = vec![
        "house rules (no bait, link, self-promotion, \" / \" break)".to_owned(),
        "spelling (word list, names as in the facts, the judge)".to_owned(),
        "subject named in the first line".to_owned(),
        "claims verified against the facts".to_owned(),
        format!("reviewer scores {} (total {total:.1})", review.scores),
    ];
    let date = Utc::now().format("%Y-%m-%d").to_string();
    let entry = shiplog::playbook::Entry {
        draft: draft.0,
        date: &date,
        title,
        material: &facts,
        picture: picture.as_deref(),
        format,
        why: angle,
        checks: &checks,
        text,
    };
    if let Err(error) = shiplog::playbook::append(path, &entry) {
        tracing::warn!(%error, "could not add the post to the playbook");
    }
}

/// Reviewers often answer "fix" with replacement text, and often the draft already says it.
fn already_said(draft: &str, fix: &str) -> bool {
    let fix = fix.trim();
    let fix = fix.strip_prefix("Revised:").unwrap_or(fix);
    let fix = tokens(fix).join(" ");
    !fix.is_empty() && tokens(draft).join(" ").contains(&fix)
}

/// A GIF only works as the punchline of a short setup that ends in a colon ("me after the
/// update :"); on anything else it is decoration.
fn gif_can_land(version: &Version) -> bool {
    let last_line = version
        .text
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty());
    last_line.is_some_and(|line| line.trim_end().ends_with(':'))
        && version.text.chars().count() <= GIF_MAX_CHARS
}

/// The versions that pass the house rules and the privacy gate: no secret, e-mail address or
/// local path, and nothing from the never-mention list.
fn keep_passing(
    versions: Vec<Version>,
    source: &str,
    never: &NeverMention,
    style: Style,
    standalone: bool,
    rejected: &mut Vec<Rejected>,
) -> Vec<Version> {
    versions
        .into_iter()
        .filter_map(|version| {
            let verdict = match checks::check(
                &version.text,
                &version.specifics,
                source,
                write::PROFILE,
                &style,
            ) {
                Ok(()) if standalone => checks::check_subject(&version.text)
                    .map_err(|reason| reason.to_string())
                    .and_then(|()| privacy::violation(&version.text, never).map_or(Ok(()), Err)),
                Ok(()) => privacy::violation(&version.text, never).map_or(Ok(()), Err),
                Err(reason) => Err(reason.to_string()),
            };
            match verdict {
                Ok(()) => Some(version),
                Err(reason) => {
                    rejected.push(Rejected {
                        text: version.text,
                        reason,
                    });
                    None
                }
            }
        })
        .collect()
}

/// Applies the reviewer's fix once. The revision must pass the same house rules, otherwise the
/// original stands. Returns whether the fix was applied.
async fn improve(
    model: &dyn ModelClient,
    source: &str,
    never: &NeverMention,
    guidance: &Guidance,
    version: Version,
    fix: &str,
) -> (Version, bool) {
    let step = trace::begin(Kind::Writer).await;
    let (version, applied) = revise_once(model, source, never, guidance, version, fix).await;
    if applied {
        step.end(
            State::Ok,
            "Revised the best version",
            None,
            vec![Line::new(None, "revised", version.text.clone())],
        )
        .await;
    } else {
        step.end(
            State::Skipped,
            "Kept the best version as it was",
            None,
            vec![],
        )
        .await;
    }
    (version, applied)
}

async fn revise_once(
    model: &dyn ModelClient,
    source: &str,
    never: &NeverMention,
    guidance: &Guidance,
    version: Version,
    fix: &str,
) -> (Version, bool) {
    match write::revise(model, source, &version, fix, guidance).await {
        Ok(revised) => {
            let broken = match checks::check(
                &revised.text,
                &revised.specifics,
                source,
                write::PROFILE,
                &guidance.style,
            ) {
                Ok(()) => privacy::violation(&revised.text, never),
                Err(reason) => Some(reason.to_string()),
            };
            if let Some(reason) = broken {
                tracing::debug!(%reason, "revision broke a house rule; keeping the original");
                (version, false)
            } else {
                (revised, true)
            }
        }
        Err(error) => {
            tracing::warn!(%error, "revision failed");
            (version, false)
        }
    }
}

mod project;

pub use project::{retry_story, rewrite_version};

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use chrono::Utc;
    use futures_util::stream;

    use super::*;
    use crate::engine::news::NewsItem;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    const POST: &str = "Anthropic (@AnthropicAI) posted:\nClaude 6 ships with a 1M token context window and writes Rust";

    /// Plays the writer, the reviewer and the fact check, telling them apart by their prompts.
    struct Script {
        draft: &'static str,
        /// The phrase the writer says it took from the source.
        specific: &'static str,
    }

    impl Script {
        fn quoting(draft: &'static str) -> Self {
            Self {
                draft,
                specific: "1M token context window",
            }
        }
    }

    #[async_trait]
    impl ModelClient for Script {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let system = request.messages[0].text();
            let reply = if system.starts_with("You ghost-write") {
                serde_json::json!({
                    "angle": "context window",
                    "posts": [{"format": "take", "text": self.draft,
                               "specifics": [self.specific]}]
                })
            } else if system.starts_with("You are the strict final editor") {
                serde_json::json!({"choice": 0, "critique": "", "reasons": []})
            } else if system.starts_with("You are a blunt X editor") {
                serde_json::json!({"reviews": [{
                    "index": 0, "hook": 9, "specificity": 9, "context": 9, "voice": 9,
                    "shareability": 8, "replyability": 6, "risk": 9, "grounding": 9, "fix": ""
                }]})
            } else {
                serde_json::json!({"claims": []})
            };
            let events = [
                Ok(ChatEvent::TextDelta(reply.to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    /// The script, run as if its route started in the cloud: `at_once` requests at a time, with
    /// the most that were ever in flight counted.
    struct Cloud {
        script: Script,
        at_once: usize,
        now: std::sync::atomic::AtomicUsize,
        peak: std::sync::atomic::AtomicUsize,
    }

    #[async_trait]
    impl ModelClient for Cloud {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            use std::sync::atomic::Ordering;
            let now = self.now.fetch_add(1, Ordering::SeqCst) + 1;
            self.peak.fetch_max(now, Ordering::SeqCst);
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            let answer = self.script.chat(request).await;
            self.now.fetch_sub(1, Ordering::SeqCst);
            answer
        }

        fn parallel(&self, _task: Purpose) -> usize {
            self.at_once
        }
    }

    #[tokio::test]
    async fn a_cloud_route_drafts_several_stories_at_once_and_the_local_model_one() {
        let store = Store::open_in_memory().unwrap();
        for (n, name) in [(1, "Claude 6"), (2, "Gemini 4"), (3, "Llama 5")] {
            let item = NewsItem {
                source: "x".into(),
                url: format!("https://x.com/lab{n}/status/{n}"),
                title: format!("@Lab{n}: {name}"),
                summary: POST.into(),
                points: None,
                published_at: None,
                fetched_at: Utc::now(),
            };
            store.record_news(vec![item]).await.unwrap();
        }
        let cloud = Cloud {
            script: Script::quoting(
                "Claude 6 has 1M token context window now and i still can't finish a login page",
            ),
            at_once: 2,
            now: std::sync::atomic::AtomicUsize::new(0),
            peak: std::sync::atomic::AtomicUsize::new(0),
        };
        let (http, skills) = (reqwest::Client::new(), SkillLibrary::empty());
        let reports = draft_next(&cloud, &http, &store, &skills).await.unwrap();
        assert_eq!(reports.len(), 2);
        assert_eq!(cloud.peak.load(std::sync::atomic::Ordering::SeqCst), 2);
        // The plain script is local: one story, the one left.
        let local = Script::quoting(
            "Claude 6 has 1M token context window now and i still can't finish a login page",
        );
        let reports = draft_next(&local, &http, &store, &skills).await.unwrap();
        assert_eq!(reports.len(), 1);
        assert!(matches!(
            draft_next(&local, &http, &store, &skills).await,
            Err(PipelineError::NothingToDo)
        ));
    }

    async fn story_for(store: &Store, url: &str) -> i64 {
        let item = NewsItem {
            source: "x".into(),
            url: url.into(),
            title: "@AnthropicAI: Claude 6".into(),
            summary: POST.into(),
            points: None,
            published_at: None,
            fetched_at: Utc::now(),
        };
        store.record_news(vec![item]).await.unwrap();
        store.recent_stories(1).await.unwrap()[0].id
    }

    #[tokio::test]
    async fn a_risky_draft_is_kept_with_all_its_scores() {
        let store = Store::open_in_memory().unwrap();
        let story_id = story_for(&store, "https://x.com/AnthropicAI/status/42").await;
        let model = Script::quoting(
            "Claude 6 has 1M token context window now and i still can't finish a login page",
        );
        let report = draft_quote(
            &model,
            &reqwest::Client::new(),
            &store,
            &SkillLibrary::empty(),
            story_id,
        )
        .await
        .unwrap();
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let drafts = store.open_drafts().await.unwrap();
        let scores = drafts[0].scores.unwrap();
        assert_eq!(
            (scores.shareability, scores.replyability, scores.risk),
            (8, 6, 9)
        );
    }

    #[tokio::test]
    async fn a_draft_that_repeats_six_words_of_the_post_is_dropped() {
        let store = Store::open_in_memory().unwrap();
        let story_id = story_for(&store, "https://x.com/AnthropicAI/status/42").await;
        let model =
            Script::quoting("claude 6 ships with a 1M token context window and nobody asked");
        let report = draft_quote(
            &model,
            &reqwest::Client::new(),
            &store,
            &SkillLibrary::empty(),
            story_id,
        )
        .await
        .unwrap();
        assert_eq!(report.drafts.len(), 0);
        assert!(store.open_drafts().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_fresh_post_becomes_a_story_to_quote_and_is_marked_quoted() {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_authors(vec![("AnthropicAI", true)], "me".into())
            .await
            .unwrap();
        let page = serde_json::from_value(serde_json::json!({
            "page": "https://x.com/AnthropicAI", "captured_at": Utc::now(),
            "profile_followers": 900_000, "stopped_by_wall": false,
            "posts": [{
                "id": "42", "handle": "AnthropicAI", "author": "Anthropic",
                "created_at": Utc::now() - TimeDelta::minutes(20),
                "text": "Claude 6 ships with a 1M token context window and writes Rust",
                "replies": 3, "reposts": 0, "likes": 10, "bookmarks": null, "views": 5000,
                "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
                "quoted_id": null, "is_ad": false
            }]
        }))
        .unwrap();
        store
            .record_author_page(
                "AnthropicAI".into(),
                page,
                "me".into(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
        let model = Script::quoting(
            "Claude 6 has 1M token context window now and i still can't finish a login page",
        );
        let report = draft_candidate_quote(
            &model,
            &reqwest::Client::new(),
            &store,
            &SkillLibrary::empty(),
            "42",
        )
        .await
        .unwrap();
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let items = store.story_items(report.story_id).await.unwrap();
        assert_eq!(items[0].url, "https://x.com/AnthropicAI/status/42");
        assert!(store.fresh_posts("me".into()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn only_an_x_post_can_be_quoted() {
        let store = Store::open_in_memory().unwrap();
        let story_id = story_for(&store, "https://example.com/claude-6").await;
        let model = Script::quoting("unused");
        let result = draft_quote(
            &model,
            &reqwest::Client::new(),
            &store,
            &SkillLibrary::empty(),
            story_id,
        )
        .await;
        assert!(matches!(result, Err(PipelineError::NotAnXPost(_))));
    }

    #[tokio::test]
    async fn an_episode_draft_rests_on_its_facts_and_respects_the_never_mention_list() {
        async fn episode_report(store: &Store) -> Report {
            let facts = ["A watchdog stops the model at 98 C.".to_owned()];
            // A story of the retired backlog, which old rows in the store still hold.
            let item = NewsItem {
                source: "retired-backlog".into(),
                url: format!("{}3", crate::store::EPISODE_URL_PREFIX),
                title: "A laptop GPU at 98 C".into(),
                summary: facts.join("\n"),
                points: None,
                published_at: None,
                fetched_at: Utc::now(),
            };
            store.record_news(vec![item]).await.unwrap();
            let episode = store.recent_stories(1).await.unwrap()[0].id;
            let model = Script {
                draft: "My laptop gpu hits 98 C, so a watchdog stops the local model before it cooks",
                specific: "stops the model at 98 C",
            };
            let skills = SkillLibrary::empty();
            draft_story(&model, &reqwest::Client::new(), store, &skills, episode)
                .await
                .unwrap()
        }

        let store = Store::open_in_memory().unwrap();
        let report = episode_report(&store).await;
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!(draft.story_title.as_deref(), Some("A laptop GPU at 98 C"));

        let store = Store::open_in_memory().unwrap();
        store.add_never_term("watchdog", "").await.unwrap();
        let report = episode_report(&store).await;
        assert_eq!(report.drafts.len(), 0);
        assert!(report.rejected[0].reason.contains("never-mention"));
    }

    fn version(text: &str) -> Version {
        Version {
            format: "reaction".into(),
            text: text.into(),
            specifics: Vec::new(),
            media: Media::NONE,
        }
    }

    #[test]
    fn gifs_only_finish_a_short_setup_ending_in_a_colon() {
        assert!(gif_can_land(&version(
            "me after reading the claude 6 changelog :"
        )));
        assert!(!gif_can_land(&version(
            "Claude: found a planet\nCursor: deleted my work"
        )));
        assert!(!gif_can_land(&version(&format!("{} :", "a".repeat(130)))));
    }

    #[test]
    fn a_fix_the_draft_already_says_is_not_shown_again() {
        let draft = "the whole $1k donation booked as fees\n\nthis is math";
        assert!(already_said(draft, "Revised: this is math"));
        assert!(already_said(draft, "this is   MATH."));
        assert!(!already_said(draft, "Revised: this is maths"));
        assert!(!already_said(draft, "cut the second line"));
        assert!(!already_said(draft, "Revised:"));
    }
}
