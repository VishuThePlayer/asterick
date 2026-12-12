//! A story made from one of his projects: planned first, written as two or three genuinely
//! different versions, each checked and marked, then put to the strict editor, which picks one
//! or none. Every version is stored with its marks and the reasons given, so he can read them
//! side by side and choose another before anything is posted.

use super::{
    Editor, PROJECT_MIN_SCORE, PipelineError, Rejected, Report, Thought, Writing, ask_editor,
    improve, keep, material, review, voice, with_formats, write,
};
use crate::engine::checks;
use crate::engine::dedupe::Corpus;
use crate::engine::guidance::Guidance;
use crate::engine::project::{self as craft, Brief, Plan, Planned, Take};
use crate::engine::review::{Review, Scores};
use crate::engine::write::Version;
use crate::model::ModelClient;
use crate::privacy::{self, NeverMention};
use crate::shiplog::{self, capture::Capture};
use crate::skills::SkillLibrary;
use crate::store::{Made, MediaFile, NewVersion, PictureCall, Store, StoryVersion, VersionVerdict};
use crate::trace::{self, Kind, Line, State};

/// Write rounds for a project story: the second is told why the first fell short.
const ROUNDS: u32 = 2;
/// What the reviser is told besides the editor's edits, so his typing survives the edit.
const KEEP_HIS_TYPING: &str = "Keep his typing exactly as it is: the same capitals and lowercase \
     the post has now (a lowercase \"i\" stays lowercase), and no full stop added at the end. No \
     long dash, no semicolon.";

/// Whether a made story goes through the plan and its versions: a post about one of his
/// projects. A remix borrows someone's format and a thread is long, so they keep their own path.
pub(super) fn planned(made: &Made) -> bool {
    !matches!(made.kind.as_str(), "remix" | "thread")
}

/// Why the editor's pick was not kept after all.
const FINAL_CHECK: &str = "the editor's pick failed a final check: a claim the facts do not back \
     or wording copied from an earlier post";

/// One version on its way through a round.
struct Entry {
    take: Take,
    review: Option<Review>,
    total: Option<f64>,
    /// Why it is out, when it is.
    fail: Option<String>,
    /// The file that goes with it, when the plan said its content has to be seen.
    picture: Option<MediaFile>,
}

impl Entry {
    fn stored(&self) -> NewVersion {
        NewVersion {
            angle: self.take.angle.clone(),
            format: self.take.version.format.clone(),
            text: self.take.version.text.clone(),
            why: self.take.why.clone(),
            score: self.total,
            scores: self.review.as_ref().map(|review| review.scores),
            verdict: if self.fail.is_none() {
                VersionVerdict::Cleared
            } else {
                VersionVerdict::Failed
            },
            reason: self.fail.clone().unwrap_or_default(),
            picture: PictureCall {
                needed: self.take.plan.needs_picture,
                why: self.take.plan.picture_why.clone(),
                path: self.picture.as_ref().map(|file| file.path.clone()),
            },
        }
    }
}

/// Where a version's picture comes from when its content has to be seen: a file from his clone
/// that the story already offers, a proof picture that shows the post's number, and last a
/// screenshot of the project's page taken through Comma. Comma is asked once a story.
struct Pictures<'a> {
    store: &'a Store,
    story_id: i64,
    made: &'a Made,
    capture: Option<&'a dyn Capture>,
    /// Whether Comma was asked already, and what it gave.
    asked: bool,
    taken: Option<MediaFile>,
}

impl Pictures<'_> {
    async fn find(&mut self, text: &str) -> Option<MediaFile> {
        if let Some(file) = self.made.media.first() {
            return Some(file.clone());
        }
        let name = format!("proof-{}", self.story_id);
        if let Some(file) = shiplog::proof::find(self.store, &name, text).await {
            return Some(file);
        }
        if !self.asked {
            self.asked = true;
            self.taken = self.screenshot().await;
        }
        self.taken.clone()
    }

    /// A screenshot of the project's public page, kept with his other shots.
    async fn screenshot(&self) -> Option<MediaFile> {
        let capture = self.capture?;
        let name = self.made.project.as_deref()?;
        let projects = self.store.projects().await.ok()?;
        let project = projects
            .iter()
            .find(|project| project.name.eq_ignore_ascii_case(name))?;
        let url = shiplog::capture::page_of(
            project.link.as_deref(),
            project.github_repo.as_deref(),
            project.is_private,
        )?;
        let step = trace::begin(Kind::Read).await;
        let Some(taken) = capture.page(&url).await else {
            let said = format!("Comma could not take a screenshot of {url}");
            step.end(State::Failed, said, None, vec![]).await;
            return None;
        };
        let path = match shiplog::shots::published() {
            Some(shots) => {
                shiplog::capture::keep_in(&shots.dir, &format!("page-{}", self.story_id), &taken)
            }
            None => taken,
        };
        let said = format!("Comma took a screenshot of {url}");
        step.end(State::Ok, said, None, vec![]).await;
        Some(MediaFile {
            project: project.name.clone(),
            path: path.to_string_lossy().into_owned(),
            kind: "screenshot".to_owned(),
            why: format!("{}'s page", project.name),
        })
    }
}

/// Finds the picture of each version whose content has to be seen. One that needs a picture and
/// cannot have one is out; the other versions of the story go on.
async fn picture_step(pictures: &mut Pictures<'_>, entries: &mut [Entry]) {
    for entry in entries
        .iter_mut()
        .filter(|entry| entry.fail.is_none() && entry.take.plan.needs_picture)
    {
        entry.picture = pictures.find(&entry.take.version.text).await;
        if entry.picture.is_none() {
            entry.fail = Some(format!(
                "it needs a picture ({}) and none could be had",
                entry.take.plan.picture_why
            ));
        }
    }
}

/// The house rules, the privacy gate and the read-like-him check, for one version.
fn check_one(version: &Version, writing: &Writing<'_>) -> Result<(), String> {
    checks::check(
        &version.text,
        &version.specifics,
        writing.source,
        write::PROFILE,
        &writing.guidance.style,
    )
    .map_err(|reason| reason.to_string())?;
    checks::check_subject(&version.text).map_err(|reason| reason.to_string())?;
    if let Some(reason) = privacy::violation(&version.text, writing.never) {
        return Err(reason);
    }
    craft::humanized(&version.text)
}

/// Thinks the post through, as a step on the story's timeline.
async fn plan_step(
    model: &dyn ModelClient,
    writing: &Writing<'_>,
    made: &Made,
) -> Result<Planned, PipelineError> {
    let pictures: Vec<String> = made
        .media
        .iter()
        .map(|file| format!("{}: {}", file.kind, file.why))
        .collect();
    let step = trace::begin(Kind::Writer).await;
    match craft::plan(model, writing.source, &pictures).await {
        Ok(Planned::Skip(reason)) => {
            step.end(
                State::Skipped,
                format!("Planned it and found nothing worth a post: {reason}"),
                None,
                vec![],
            )
            .await;
            Ok(Planned::Skip(reason))
        }
        Ok(Planned::Plan(plan)) => {
            let summary = &plan.summary;
            let mut lines = vec![
                Line::new(None, "what changed", summary.changed.clone()),
                Line::new(None, "why a stranger cares", summary.why_care.clone()),
                Line::new(None, "the one number", summary.number.clone()),
                Line::new(None, "the picture", summary.picture.clone()),
            ];
            lines.extend(
                plan.angles
                    .iter()
                    .map(|angle| Line::new(None, angle.format.clone(), angle.angle.clone())),
            );
            step.end(
                State::Ok,
                format!("Planned the post: {} ways to tell it", plan.angles.len()),
                None,
                lines,
            )
            .await;
            Ok(Planned::Plan(plan))
        }
        Err(error) => {
            step.end(
                State::Failed,
                format!("The plan could not be made: {error}"),
                None,
                vec![],
            )
            .await;
            Err(error.into())
        }
    }
}

/// Why a marked version is out: a typo, a reviewer gate, or a total under the project bar.
fn shortfall(review: &Review, standalone: bool) -> Option<String> {
    let spelling = review.spelling.trim();
    if !spelling.is_empty() {
        return Some(format!("spelling: {spelling}"));
    }
    match review.scores.total(standalone) {
        None => Some(format!("a reviewer gate failed: {}", review.scores)),
        Some(total) if total < PROJECT_MIN_SCORE => Some(format!(
            "marked {total:.1}, under the {PROJECT_MIN_SCORE} a project post needs"
        )),
        Some(_) => None,
    }
}

/// Marks the versions that passed the checks, as a step, and sets each one's total or why it is
/// out: the reviewer skipped it, a typo, a gate, or a total under the project bar.
async fn mark(
    model: &dyn ModelClient,
    writing: &Writing<'_>,
    entries: &mut [Entry],
) -> Result<(), PipelineError> {
    let passing: Vec<usize> = (0..entries.len())
        .filter(|index| entries[*index].fail.is_none())
        .collect();
    if passing.is_empty() {
        return Ok(());
    }
    let versions: Vec<Version> = passing
        .iter()
        .map(|index| entries[*index].take.version.clone())
        .collect();
    let step = trace::begin(Kind::Checks).await;
    let reviews = match review::review(model, writing.source, &versions, writing.guidance).await {
        Ok(reviews) => reviews,
        Err(error) => {
            step.end(State::Failed, "The editor could not run", None, vec![])
                .await;
            return Err(error.into());
        }
    };
    let mut lines = Vec::new();
    for (place, index) in passing.into_iter().enumerate() {
        let entry = &mut entries[index];
        let Some(review) = reviews.iter().find(|review| review.index == place) else {
            entry.fail = Some("the reviewer skipped it".to_owned());
            continue;
        };
        entry.fail = shortfall(review, writing.standalone);
        // The marks still show beside a version a gate dropped.
        entry.total = Some(
            review
                .scores
                .total(writing.standalone)
                .unwrap_or_else(|| review.scores.weighted()),
        );
        lines.push(Line::new(
            Some(entry.fail.is_none()),
            entry
                .total
                .map_or_else(String::new, |total| format!("{total:.1}")),
            entry.take.version.text.clone(),
        ));
        entry.review = Some(review.clone());
    }
    let cleared = entries.iter().filter(|entry| entry.fail.is_none()).count();
    step.end(
        State::of(cleared > 0),
        format!("{cleared} versions cleared the {PROJECT_MIN_SCORE} bar"),
        (cleared == 0).then_some("score"),
        lines,
    )
    .await;
    Ok(())
}

/// Writes a round's versions and runs the checks on each: his rules, the read-like-him check,
/// and that no version rewords another.
async fn write_round(
    model: &dyn ModelClient,
    writing: &Writing<'_>,
    plan: &Plan,
    feedback: &str,
    (report, pictures): (&mut Report, &mut Pictures<'_>),
) -> Result<Vec<Entry>, PipelineError> {
    let brief = Brief {
        playbook: writing.playbook,
        learned: writing.learned,
        feedback,
        guidance: writing.guidance,
    };
    let step = trace::begin(Kind::Writer).await;
    let written = match craft::write_versions(model, writing.source, plan, &brief).await {
        Ok(written) => written,
        Err(error) => {
            step.end(
                State::Failed,
                format!("The writer could not run: {error}"),
                None,
                vec![],
            )
            .await;
            return Err(error.into());
        }
    };
    step.end(
        State::Ok,
        format!("Wrote {} versions", written.takes.len()),
        None,
        written
            .takes
            .iter()
            .map(|take| Line::new(None, take.version.format.clone(), take.version.text.clone()))
            .collect(),
    )
    .await;
    report.reasoning = Some(written.reasoning);

    let step = trace::begin(Kind::Checks).await;
    let mut entries: Vec<Entry> = Vec::new();
    for take in written.takes {
        let fail = check_one(&take.version, writing).err().or_else(|| {
            entries
                .iter()
                .position(|other| {
                    other.fail.is_none()
                        && craft::alike(&other.take.version.text, &take.version.text)
                })
                .map(|other| format!("a reworded copy of version {}", other + 1))
        });
        entries.push(Entry {
            take,
            review: None,
            total: None,
            fail,
            picture: None,
        });
    }
    picture_step(pictures, &mut entries).await;
    let passed = entries.iter().filter(|entry| entry.fail.is_none()).count();
    step.end(
        State::of(passed > 0),
        format!("{passed} of {} versions passed your rules", entries.len()),
        (passed == 0).then_some("house_rules"),
        entries
            .iter()
            .filter_map(|entry| {
                let reason = entry.fail.as_ref()?;
                Some(Line::new(
                    Some(false),
                    reason.clone(),
                    entry.take.version.text.clone(),
                ))
            })
            .collect(),
    )
    .await;
    mark(model, writing, &mut entries).await?;
    report.rejected.extend(entries.iter().filter_map(|entry| {
        Some(Rejected {
            text: entry.take.version.text.clone(),
            reason: entry.fail.clone()?,
        })
    }));
    Ok(entries)
}

/// What the next round is told: each version of this one and why it fell short.
fn feedback_from(entries: &[Entry], editor: Option<&str>) -> String {
    let mut feedback = String::from(
        "Your previous versions were not good enough. Do not reuse their wording or their first \
         lines. Find a plainer, more specific way in for each angle.\n",
    );
    if let Some(why) = editor {
        feedback.push_str(&["A strict editor turned them all down: ", why, "\n"].concat());
    }
    for entry in entries {
        let why = entry
            .fail
            .as_deref()
            .unwrap_or("passed, and was not enough");
        feedback.push_str(&["- (", why, "): ", &entry.take.version.text, "\n"].concat());
    }
    feedback
}

/// Applies the editor's edits to its pick, once. The edit stands only if it still reads like him.
async fn edited_pick(
    model: &dyn ModelClient,
    writing: &Writing<'_>,
    version: &Version,
    critique: &str,
) -> Version {
    if critique.trim().is_empty() {
        return version.clone();
    }
    let fix = [critique.trim(), "\n", KEEP_HIS_TYPING].concat();
    let (revised, applied) = improve(
        model,
        writing.source,
        writing.never,
        writing.guidance,
        version.clone(),
        &fix,
    )
    .await;
    if applied && check_one(&revised, writing).is_ok() {
        revised
    } else {
        version.clone()
    }
}

/// Plans and writes the story when it is one of his project stories, and marks it handled.
/// `false` leaves the story to the caller's own rounds.
pub(super) async fn took(
    model: &dyn ModelClient,
    store: &Store,
    corpus: &Corpus,
    writing: &Writing<'_>,
    made: Option<&Made>,
    report: &mut Report,
) -> Result<bool, PipelineError> {
    let Some(made) = made.filter(|made| planned(made) && writing.own_work.is_some()) else {
        return Ok(false);
    };
    let note = write(model, store, corpus, writing, made, report).await?;
    report.skipped.clone_from(&note);
    store.mark_story_processed(report.story_id, note).await?;
    Ok(true)
}

/// A round's versions as stored: the entries, their ids, and which of them cleared the bar.
struct Round {
    entries: Vec<Entry>,
    ids: Vec<i64>,
    cleared: Vec<usize>,
}

/// The editor turned the round down: each version that had cleared says why.
async fn turned_down(
    store: &Store,
    round: &Round,
    why: &str,
    reasons: &[String],
) -> Result<(), PipelineError> {
    for (place, index) in round.cleared.iter().enumerate() {
        let why = reasons.get(place).map_or(why, String::as_str);
        let reason = format!("The strict editor turned it down: {why}");
        store
            .judge_version(round.ids[*index], VersionVerdict::Failed, reason)
            .await?;
    }
    Ok(())
}

/// The editor picked candidate `choice` of the round: the others keep its line on them, its
/// edits are applied to the pick, and the pick is stored as the story's draft. `false` when the
/// pick failed a final check and no draft was kept.
async fn settle(
    model: &dyn ModelClient,
    store: &Store,
    corpus: &Corpus,
    writing: &Writing<'_>,
    round: &Round,
    (choice, said): (usize, Editor),
    report: &mut Report,
) -> Result<bool, PipelineError> {
    for (place, index) in round.cleared.iter().enumerate() {
        if place != choice {
            let reason = said.reasons.get(place).cloned().unwrap_or_else(|| {
                "It passed every check; the editor preferred another.".to_owned()
            });
            store
                .judge_version(round.ids[*index], VersionVerdict::Cleared, reason)
                .await?;
        }
    }
    let entry = &round.entries[round.cleared[choice]];
    let id = round.ids[round.cleared[choice]];
    let (Some(review), Some(total)) = (entry.review.as_ref(), entry.total) else {
        return Ok(false);
    };
    let version = edited_pick(model, writing, &entry.take.version, &said.critique).await;
    // The edit is done here, so the draft is stored as it stands.
    let mut review = review.clone();
    review.fix = String::new();
    let reasoning = if entry.take.why.is_empty() {
        report.reasoning.clone().unwrap_or_default()
    } else {
        entry.take.why.clone()
    };
    let editor_reasoning = said.reasoning.clone();
    let thought = Thought {
        angle: Some(&entry.take.angle),
        reasoning: &reasoning,
        editor: said,
    };
    let text = version.text.clone();
    // The picture goes along only when the plan said this version's content has to be seen.
    let needs_picture = entry.take.plan.needs_picture;
    let writing = &Writing {
        attach: entry.picture.as_ref().filter(|_| needs_picture),
        needs_picture,
        text_only: !needs_picture,
        ..*writing
    };
    let kept = keep(
        model,
        store,
        corpus,
        writing,
        (report.story_id, 0),
        (version, &review, total),
        &thought,
    )
    .await?;
    let Some(draft) = kept else {
        store
            .judge_version(id, VersionVerdict::Failed, FINAL_CHECK.to_owned())
            .await?;
        return Ok(false);
    };
    store
        .judge_version(id, VersionVerdict::Picked, editor_reasoning)
        .await?;
    store.settle_pick(id, text).await?;
    report.drafts.push(draft);
    Ok(true)
}

/// What the editor is told about pictures: for each candidate, the picture it goes out with, or
/// that it is text only and why that is enough.
fn pictures_said(round: &Round) -> String {
    let mut said = String::from("per candidate");
    for (place, index) in round.cleared.iter().enumerate() {
        let entry = &round.entries[*index];
        let line = match &entry.picture {
            Some(file) => format!("{}: {}", file.kind, file.why),
            None => format!("none, text only ({})", entry.take.plan.picture_why),
        };
        said.push_str(&["\n- candidate ", &place.to_string(), ": ", &line].concat());
    }
    said
}

/// Plans, writes and judges a project story. Returns why no draft was kept, when none was.
async fn write(
    model: &dyn ModelClient,
    store: &Store,
    corpus: &Corpus,
    writing: &Writing<'_>,
    made: &Made,
    report: &mut Report,
) -> Result<Option<String>, PipelineError> {
    let story_id = report.story_id;
    let plan = match plan_step(model, writing, made).await? {
        Planned::Skip(reason) => return Ok(Some(reason)),
        Planned::Plan(plan) => plan,
    };
    store
        .save_story_plan(story_id, plan.summary.clone())
        .await?;
    report.angle = Some(plan.summary.changed.clone());
    let mut pictures = Pictures {
        store,
        story_id,
        made,
        capture: shiplog::capture::published(),
        asked: false,
        taken: None,
    };

    let mut feedback = String::new();
    let mut note = None;
    for number in 1..=ROUNDS {
        trace::round(number);
        let shared = (&mut *report, &mut pictures);
        let entries = write_round(model, writing, &plan, &feedback, shared).await?;
        let ids = store
            .save_versions(
                story_id,
                number,
                entries.iter().map(Entry::stored).collect(),
            )
            .await?;
        let cleared = (0..entries.len())
            .filter(|index| entries[*index].fail.is_none())
            .collect();
        let round = Round {
            entries,
            ids,
            cleared,
        };
        if round.cleared.is_empty() {
            note = Some(format!(
                "no version passed the checks and the {PROJECT_MIN_SCORE} bar: a project post has to be very good"
            ));
            feedback = feedback_from(&round.entries, None);
            continue;
        }
        let texts: Vec<&str> = round
            .cleared
            .iter()
            .map(|index| round.entries[*index].take.version.text.as_str())
            .collect();
        let picture = pictures_said(&round);
        let source = writing.source;
        let asked = ask_editor(model, store, story_id, source, &texts, Some(&picture)).await?;
        let why = match asked {
            Ok(chosen) => {
                if settle(model, store, corpus, writing, &round, chosen, report).await? {
                    return Ok(None);
                }
                FINAL_CHECK.to_owned()
            }
            Err(refused) => {
                turned_down(store, &round, &refused.why, &refused.reasons).await?;
                refused.why
            }
        };
        feedback = feedback_from(&round.entries, Some(&why));
        note = Some(why);
    }
    Ok(note)
}

/// The reviewer's marks for one version on its own, and why it falls short when it does.
async fn marked_alone(
    model: &dyn ModelClient,
    source: &str,
    version: &Version,
    guidance: &Guidance,
) -> Result<(Option<Scores>, Option<String>), PipelineError> {
    let versions = [version.clone()];
    let reviews = review::review(model, source, &versions, guidance).await?;
    Ok(match reviews.first() {
        Some(review) => (Some(review.scores), shortfall(review, true)),
        None => (None, Some("the reviewer skipped it".to_owned())),
    })
}

/// Writes one stored version again, at his request: the same story and plan, a new way in. The
/// new text gets the same checks and marks; the strict editor does not read it, so it is never
/// its pick. When the story's draft carried the version, a fresh draft carries the new text.
///
/// # Errors
/// The version is not there, the story's post is already out, or the model could not answer.
pub async fn rewrite_version(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    version_id: i64,
) -> Result<StoryVersion, PipelineError> {
    let old = store.story_version(version_id).await?;
    let trace_id = format!("story:{}", old.story_id);
    trace::scope(store, trace_id, rewrite(model, http, store, skills, old)).await
}

async fn rewrite(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    old: StoryVersion,
) -> Result<StoryVersion, PipelineError> {
    let story_id = old.story_id;
    let items = store.story_items(story_id).await?;
    if items.is_empty() {
        return Err(PipelineError::EmptyStory(story_id));
    }
    let material = material::gather(http, &items).await;
    let playbook = skills.playbooks(material.skills());
    let source = material.text;
    let topic = voice::topic_of(&source);
    let learned = store.learned_prompt("original", topic).await?;
    let learned = with_formats(store, &learned.text, &source).await?;
    let guidance = Guidance::load(store, "original", topic, &[])
        .await?
        .with_voice_lines(store, &source)
        .await?;
    let never = store.never_mention().await?;
    let summary = store.story_plan(story_id).await?.unwrap_or_default();
    let plan = Plan {
        summary,
        angles: vec![craft::Angle {
            format: old.format.clone(),
            angle: old.angle.clone(),
            needs_picture: old.needs_picture,
            picture_why: old.picture_why.clone(),
        }],
    };
    let siblings = store.story_versions(story_id).await?;
    let others: Vec<String> = siblings
        .iter()
        .filter(|version| version.round == old.round)
        .map(|version| version.text.clone())
        .collect();
    let feedback = if old.reason.is_empty() {
        String::new()
    } else {
        format!("The version being replaced fell short: {}", old.reason)
    };
    let brief = Brief {
        playbook: &playbook,
        learned: &learned,
        feedback: &feedback,
        guidance: &guidance,
    };
    let take = again_step(model, &source, &plan, &others, &brief).await?;
    let mut new = judged_alone(model, (&source, &guidance, &never), take, &others).await?;
    // The same call on a picture as the version it replaces, and the same file.
    new.picture.path.clone_from(&old.picture);
    if new.picture.needed && new.picture.path.is_none() && new.verdict != VersionVerdict::Failed {
        new.verdict = VersionVerdict::Failed;
        new.reason = format!(
            "it needs a picture ({}) and none could be had",
            new.picture.why
        );
    }
    Ok(store.rewrite_version(old.id, new).await?)
}

/// The writer writing one version again, as a step.
async fn again_step(
    model: &dyn ModelClient,
    source: &str,
    plan: &Plan,
    others: &[String],
    brief: &Brief<'_>,
) -> Result<Take, PipelineError> {
    let step = trace::begin(Kind::Writer).await;
    match craft::write_again(model, source, plan, others, brief).await {
        Ok(take) => {
            let line = Line::new(None, take.version.format.clone(), take.version.text.clone());
            step.end(State::Ok, "Wrote one version again", None, vec![line])
                .await;
            Ok(take)
        }
        Err(error) => {
            let said = format!("The writer could not run: {error}");
            step.end(State::Failed, said, None, vec![]).await;
            Err(error.into())
        }
    }
}

/// A version written again, through the same checks and marks as a round's versions. The strict
/// editor does not read it, so it clears or fails and is never a pick.
async fn judged_alone(
    model: &dyn ModelClient,
    (source, guidance, never): (&str, &Guidance, &NeverMention),
    take: Take,
    others: &[String],
) -> Result<NewVersion, PipelineError> {
    let text = &take.version.text;
    let check = checks::check(
        text,
        &take.version.specifics,
        source,
        write::PROFILE,
        &guidance.style,
    )
    .map_err(|reason| reason.to_string())
    .and_then(|()| checks::check_subject(text).map_err(|reason| reason.to_string()))
    .and_then(|()| privacy::violation(text, never).map_or(Ok(()), Err))
    .and_then(|()| craft::humanized(text));
    let copy = others
        .iter()
        .any(|other| craft::alike(other, text))
        .then(|| "a reworded copy of a version already written".to_owned());
    let mut fail = check.err().or(copy);
    let (mut total, mut scores) = (None, None);
    if fail.is_none() {
        let (marks, shortfall) = marked_alone(model, source, &take.version, guidance).await?;
        total = marks.map(|scores| scores.total(true).unwrap_or_else(|| scores.weighted()));
        scores = marks;
        fail = shortfall;
    }
    let verdict = if fail.is_none() {
        VersionVerdict::Cleared
    } else {
        VersionVerdict::Failed
    };
    let reason = fail.unwrap_or_else(|| {
        "Written again at your request. It passed every check; the strict editor has not read it."
            .to_owned()
    });
    Ok(NewVersion {
        picture: PictureCall {
            needed: take.plan.needs_picture,
            why: take.plan.picture_why,
            path: None,
        },
        angle: take.angle,
        format: take.version.format,
        text: take.version.text,
        why: take.why,
        score: total,
        scores,
        verdict,
        reason,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use async_trait::async_trait;
    use futures_util::stream;
    use serde_json::{Value, json};

    use super::super::draft_story;
    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};
    use crate::shiplog::capture::Capture;
    use crate::store::NewMade;

    const MEASURED: &str = "Cut Asterick's system prompt from 4,000 to 1,155 tokens\n\ndrafts on my local model went from 40 s to 12 s";
    const QUESTION: &str = "Asterick, my local AI app, waited 40 s on every draft. the system prompt was 4,000 tokens\n\nwhat do you guys keep in yours?";
    const HYPE: &str = "Huge day for Asterick, the system prompt is 1,155 tokens now";
    const AGAIN: &str =
        "Asterick drafts in 12 s now. the fix was deleting text from a 4,000 token system prompt";

    // A fresh store asks for a capital first letter until his own posts say otherwise, so these
    // start with one; the rest is typed the way he types.

    /// Plays the planner, the writer, the reviewer, the strict editor and the claim check,
    /// telling them apart by their prompts, and counts what each was asked.
    struct Script {
        /// The candidate the strict editor picks, or none.
        choice: Option<usize>,
        critique: &'static str,
        plans: AtomicUsize,
        writes: AtomicUsize,
        edits: AtomicUsize,
    }

    impl Script {
        fn picking(choice: Option<usize>) -> Self {
            Self {
                choice,
                critique: "",
                plans: AtomicUsize::new(0),
                writes: AtomicUsize::new(0),
                edits: AtomicUsize::new(0),
            }
        }

        fn post(angle: usize, format: &str, text: &str) -> Value {
            json!({"angle": angle, "format": format, "text": text,
                   "specifics": ["1,155 tokens", "4,000", "40 s"],
                   "why": format!("bets on the {format} shape")})
        }
    }

    #[async_trait]
    impl ModelClient for Script {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let system = request.messages[0].text();
            let asked = request.messages[1].text();
            let reply = if system.starts_with("You plan one X post") {
                self.plans.fetch_add(1, Ordering::SeqCst);
                json!({
                    "changed": "Asterick's system prompt went from 4,000 to 1,155 tokens",
                    "why_care": "anyone running a local model waits on the prompt",
                    "number": "1,155 tokens: what the local model reads before every draft",
                    "picture": "the screenshot of the token counter",
                    "angles": [
                        {"format": "measured", "angle": "the before and after token counts first",
                         "needs_picture": true, "picture_why": "the counter on screen is the proof"},
                        {"format": "question", "angle": "the 40 s wait, then ask what others keep",
                         "needs_picture": false, "picture_why": "the question carries it in words"},
                        {"format": "story", "angle": "a day spent deleting prompt text",
                         "needs_picture": false, "picture_why": "nothing to see"}]
                })
            } else if system.starts_with("You write X posts as Vitthal") {
                self.writes.fetch_add(1, Ordering::SeqCst);
                if asked.contains("Write ONE new version") {
                    json!({"reasoning": "", "posts": [Self::post(0, "story", AGAIN)]})
                } else {
                    json!({"reasoning": "The first leads with the number, the second asks.",
                           "posts": [Self::post(0, "measured", MEASURED),
                                     Self::post(1, "question", QUESTION),
                                     Self::post(2, "story", HYPE)]})
                }
            } else if system.starts_with("You are a blunt X editor") {
                let reviews: Vec<Value> = (0..asked.matches("\nDRAFT ").count())
                    .map(|index| {
                        json!({"index": index, "hook": 9, "specificity": 9, "context": 9,
                               "voice": 9, "shareability": 9, "replyability": 9, "risk": 1,
                               "grounding": 9, "fix": ""})
                    })
                    .collect();
                json!({ "reviews": reviews })
            } else if system.starts_with("You are the strict final editor") {
                json!({"choice": self.choice, "critique": self.critique,
                       "reasons": ["a bare before and after", "the wait is the hook"],
                       "reasoning": "The question gives people something to answer."})
            } else if system.starts_with("You edit one X post") {
                self.edits.fetch_add(1, Ordering::SeqCst);
                // An edit that brings a long dash in is not his typing, so it must not stand.
                json!({"text": "Asterick waited 40 s on every draft \u{2014} the system prompt was 4,000 tokens",
                       "specifics": ["4,000"]})
            } else {
                json!({"claims": []})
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

    async fn project_story(store: &Store) -> i64 {
        story_with(
            store,
            vec![MediaFile {
                project: "Asterick".into(),
                path: "C:/shots/tokens.png".into(),
                kind: "screenshot".into(),
                why: "the token counter at 1,155".into(),
            }],
        )
        .await
    }

    async fn story_with(store: &Store, media: Vec<MediaFile>) -> i64 {
        store
            .record_made(NewMade {
                kind: "shiplog",
                key: "shiplog:2026-12-12".into(),
                title: "Asterick: cut the system prompt".into(),
                brief: "Write it as him.".into(),
                facts: vec![
                    "Shipped: cut the system prompt from 4,000 to 1,155 tokens".into(),
                    "Drafts on the local model went from 40 s to 12 s".into(),
                ],
                not_before: None,
                source_post_id: None,
                media,
                project: Some("Asterick".into()),
                thinking: "Picked Asterick.".into(),
            })
            .await
            .unwrap()
    }

    async fn drafted(store: &Store, model: &Script) -> (i64, Report) {
        let story_id = project_story(store).await;
        let skills = SkillLibrary::empty();
        let report = draft_story(model, &reqwest::Client::new(), store, &skills, story_id)
            .await
            .unwrap();
        (story_id, report)
    }

    #[tokio::test]
    async fn a_project_story_is_planned_and_every_version_is_kept_with_its_marks() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(Some(1));
        let (story_id, report) = drafted(&store, &model).await;

        // The plan was made once, before the one write round, and is the story's thinking.
        assert_eq!(model.plans.load(Ordering::SeqCst), 1);
        assert_eq!(model.writes.load(Ordering::SeqCst), 1);
        let plan = store.story_plan(story_id).await.unwrap().unwrap();
        assert!(plan.number.starts_with("1,155 tokens"));
        assert_eq!(plan.picture, "the screenshot of the token counter");

        // All three versions are kept: the pick, the one that lost, and the one that reads as hype.
        let versions = store.story_versions(story_id).await.unwrap();
        let stood: Vec<(&str, &str, Option<&str>)> = versions
            .iter()
            .map(|v| {
                (
                    v.format.as_str(),
                    v.verdict.as_str(),
                    v.chosen_by.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            stood,
            [
                ("measured", "cleared", None),
                ("question", "picked", Some("editor")),
                ("story", "failed", None)
            ]
        );
        assert_eq!(versions[0].reason, "a bare before and after");
        assert_eq!(versions[0].score, Some(9.0));
        assert_eq!(versions[0].angle, "the before and after token counts first");
        assert!(versions[1].reason.starts_with("The question gives people"));
        assert!(
            versions[2].reason.contains("\"huge\""),
            "{}",
            versions[2].reason
        );
        assert_eq!(
            versions[2].score, None,
            "a version that broke a rule is not marked"
        );

        // The plan's call on a picture is kept per version, with the file when one is needed.
        assert!(versions[0].needs_picture);
        assert_eq!(
            versions[0].picture_why,
            "the counter on screen is the proof"
        );
        assert_eq!(versions[0].picture.as_deref(), Some("C:/shots/tokens.png"));
        assert_eq!(
            (versions[1].needs_picture, versions[1].picture.as_deref()),
            (false, None)
        );

        // Only the editor's pick became a draft. Its words are enough, so it carries no picture
        // even though the story has one.
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!(draft.text, QUESTION);
        assert_eq!(draft.media_query, None);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        assert_eq!(candidates.len(), 1);
        assert!(!candidates[0].held);
        let shown = store
            .bip_stories(chrono::Utc::now() - chrono::TimeDelta::days(1), 5)
            .await
            .unwrap();
        assert_eq!(shown[0].versions.len(), 3);
        assert_eq!(shown[0].plan.as_ref(), Some(&plan));
        assert_eq!(shown[0].drafts[0].reasoning, "bets on the question shape");
    }

    #[tokio::test]
    async fn an_edit_that_stops_sounding_like_him_does_not_stand() {
        let store = Store::open_in_memory().unwrap();
        let model = Script {
            critique: "cut the last line",
            ..Script::picking(Some(0))
        };
        let (story_id, report) = drafted(&store, &model).await;
        assert_eq!(model.edits.load(Ordering::SeqCst), 1);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!(draft.text, MEASURED);
        // This version's number has to be seen, so the story's picture goes out with it.
        assert_eq!(draft.media_query.as_deref(), Some("C:/shots/tokens.png"));
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions[0].text, MEASURED);
        assert_eq!(versions[0].chosen_by.as_deref(), Some("editor"));
    }

    #[tokio::test]
    async fn a_text_only_post_passes_without_a_picture_and_one_that_needs_it_is_dropped_alone() {
        // No file in his clone, no proof picture, and no Comma hook in a test: nothing to show.
        let store = Store::open_in_memory().unwrap();
        let story_id = story_with(&store, Vec::new()).await;
        let model = Script::picking(Some(0));
        let skills = SkillLibrary::empty();
        let report = draft_story(&model, &reqwest::Client::new(), &store, &skills, story_id)
            .await
            .unwrap();

        // The version whose number has to be seen is dropped, and only that one.
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions[0].verdict, "failed");
        assert_eq!(
            versions[0].reason,
            "it needs a picture (the counter on screen is the proof) and none could be had"
        );
        assert_eq!(
            versions[0].score, None,
            "it never reached the reviewer or the editor"
        );

        // The story goes on: the text-only version clears the bar and the editor, and is the
        // draft, with no picture, waiting for the autopilot like any other.
        assert_eq!(versions[1].verdict, "picked");
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!((draft.text.as_str(), draft.media_query), (QUESTION, None));
        let waiting = store.autopilot_post_candidates().await.unwrap();
        assert_eq!((waiting.len(), waiting[0].held), (1, false));

        // His own choice of the dropped one has no picture to carry, so it waits for him.
        assert!(store.choose_version(versions[0].id).await.unwrap().held);
    }

    /// Stands in for Comma: hands back a file it was given and counts how often it was asked.
    struct Shot {
        file: std::path::PathBuf,
        asked: AtomicUsize,
    }

    #[async_trait]
    impl Capture for Shot {
        async fn page(&self, url: &str) -> Option<std::path::PathBuf> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            (url == "https://github.com/vishu/asterick").then(|| self.file.clone())
        }
    }

    #[tokio::test]
    async fn a_needed_picture_with_no_file_of_his_comes_from_comma_once_a_story() {
        let store = Store::open_in_memory().unwrap();
        // The seeded project gets a public page to show.
        let seeded = store.projects().await.unwrap();
        let asterick = seeded.iter().find(|p| p.name == "Asterick").unwrap().id;
        let patch = crate::store::ProjectPatch {
            link: Some("https://github.com/vishu/asterick".into()),
            ..crate::store::ProjectPatch::default()
        };
        store.update_project(asterick, patch).await.unwrap();
        let story_id = story_with(&store, Vec::new()).await;
        let made = store.made_for_story(story_id).await.unwrap().unwrap();
        let file = std::env::temp_dir().join(format!("asterick-shot-{story_id}.png"));
        let shot = Shot {
            file: file.clone(),
            asked: AtomicUsize::new(0),
        };
        let mut pictures = Pictures {
            store: &store,
            story_id,
            made: &made,
            capture: Some(&shot),
            asked: false,
            taken: None,
        };
        let found = pictures.find(MEASURED).await.unwrap();
        assert_eq!(
            (found.kind.as_str(), found.project.as_str()),
            ("screenshot", "Asterick")
        );
        assert_eq!(std::path::Path::new(&found.path), file);
        assert_eq!(pictures.find(QUESTION).await, Some(found));
        assert_eq!(shot.asked.load(Ordering::SeqCst), 1);

        // Without the hook there is nothing to show, and nothing is asked of a browser.
        pictures.capture = None;
        pictures.asked = false;
        assert_eq!(pictures.find(MEASURED).await, None);
    }

    #[tokio::test]
    async fn when_the_editor_turns_them_all_down_nothing_posts_but_he_can_still_choose() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(None);
        let (story_id, report) = drafted(&store, &model).await;
        assert_eq!(report.drafts.len(), 0);
        assert_eq!(
            report.skipped.as_deref(),
            Some("a bare before and after; the wait is the hook")
        );
        // Planned once, written twice: the second round was told why the first fell short.
        assert_eq!(model.plans.load(Ordering::SeqCst), 1);
        assert_eq!(model.writes.load(Ordering::SeqCst), 2);
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions.len(), 6);
        assert_eq!(versions[5].round, 2);
        assert!(versions.iter().all(|version| version.verdict == "failed"));
        assert_eq!(
            versions[3].reason,
            "The strict editor turned it down: a bare before and after"
        );
        assert!(store.autopilot_post_candidates().await.unwrap().is_empty());

        // His own choice of a turned-down version makes a draft that waits for him.
        let carried = store.choose_version(versions[4].id).await.unwrap();
        assert!(carried.held);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        assert_eq!((candidates.len(), candidates[0].held), (1, true));
        assert_eq!(candidates[0].text, QUESTION);
    }

    #[tokio::test]
    async fn a_version_written_again_is_checked_and_marked_and_never_the_editors_pick() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(Some(1));
        let (story_id, report) = drafted(&store, &model).await;
        let versions = store.story_versions(story_id).await.unwrap();
        let (http, skills) = (reqwest::Client::new(), SkillLibrary::empty());

        // The one that read as hype is written again and now clears; the draft is untouched.
        let again = rewrite_version(&model, &http, &store, &skills, versions[2].id)
            .await
            .unwrap();
        assert_eq!(
            (again.text.as_str(), again.verdict.as_str()),
            (AGAIN, "cleared"),
            "{}",
            again.reason
        );
        assert_eq!(again.score, Some(9.0));
        assert!(again.reason.contains("the strict editor has not read it"));
        assert_eq!(again.chosen_by, None);
        let open = store.autopilot_post_candidates().await.unwrap();
        assert_eq!((open.len(), open[0].id), (1, report.drafts[0]));

        // Writing the chosen one again replaces the draft with the new words, as his choice.
        let again = rewrite_version(&model, &http, &store, &skills, versions[1].id).await;
        // The stub writes the same text again, which rewords a version already there.
        let again = again.unwrap();
        assert_eq!(again.verdict, "failed");
        assert_eq!(again.chosen_by.as_deref(), Some("you"));
        let open = store.autopilot_post_candidates().await.unwrap();
        assert_eq!(open.len(), 1);
        assert_ne!(open[0].id, report.drafts[0]);
        assert!(open[0].held, "a version that did not clear waits for him");
    }
}
