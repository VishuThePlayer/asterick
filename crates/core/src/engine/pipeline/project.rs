//! A story made from one of his projects: planned first, written as two or three genuinely
//! different versions, each checked and marked, then put to the strict editor, which picks one
//! or none. Every version is stored with its marks and the reasons given, so he can read them
//! side by side and choose another before anything is posted.

use std::fmt::Write as _;

use super::{
    Editor, PROJECT_MIN_SCORE, PipelineError, Rejected, Report, Thought, Writing, ask_editor,
    improve, keep, material, review, voice, write,
};
use crate::engine::checks;
use crate::engine::dedupe::Corpus;
use crate::engine::guidance::Guidance;
use crate::engine::hook::{self, Hooks};
use crate::engine::project::{
    self as craft, ASKED_BEFORE, Ask, Brief, CORRECTIONS, Plan, Planned, PostMode, Take,
};
use crate::engine::review::{Review, Scores};
use crate::engine::write::Version;
use crate::model::ModelClient;
use crate::privacy::{self, NeverMention};
use crate::shiplog::{self, capture::Capture};
use crate::skills::SkillLibrary;
use crate::store::{
    Made, MediaFile, NewVersion, PictureCall, Store, StoryPlan, StoryVersion, VersionVerdict,
    XStage,
};
use crate::trace::{self, Kind, Line, State};

/// His last posted stories whose shapes the planner is shown.
const RECENT_SHAPES: usize = 4;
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

/// A retry being run: his reason is the top-priority instruction.
pub struct RetryRun {
    pub id: i64,
    pub round: u32,
    pub reason: String,
}

/// The owned side of an [`Ask`].
#[derive(Default)]
pub(super) struct AskData {
    mode: PostMode,
    project: Option<String>,
    projects: Vec<(String, String)>,
    reason: Option<String>,
    earlier: String,
    before: Vec<String>,
    corrections: Vec<String>,
    recent_shapes: Vec<String>,
}

impl AskData {
    pub(super) fn ask(&self) -> Ask<'_> {
        Ask {
            mode: self.mode,
            project: self.project.as_deref(),
            projects: &self.projects,
            reason: self.reason.as_deref(),
            earlier: &self.earlier,
            before: &self.before,
            corrections: &self.corrections,
            recent_shapes: &self.recent_shapes,
        }
    }
}

/// A story's earlier plan and versions, in the words he is shown as what he did not like.
fn earlier_of(plan: Option<&StoryPlan>, versions: &[StoryVersion]) -> String {
    const SHOWN: usize = 6;
    const CHARS: usize = 400;
    let latest = versions.iter().map(|version| version.retry).max();
    let mut earlier = String::new();
    if let Some(plan) = plan {
        let _ = writeln!(
            earlier,
            "plan: {} | the tension: {} | the fact: {}",
            plan.changed, plan.why_care, plan.number
        );
    }
    for version in versions
        .iter()
        .filter(|version| Some(version.retry) == latest)
        .take(SHOWN)
    {
        let text: String = version.text.chars().take(CHARS).collect();
        let _ = writeln!(earlier, "- ({}) {text}", version.format);
    }
    earlier.trim_end().to_owned()
}

/// How a post must introduce itself, in this order: the account's intro while nothing has been
/// posted, a project's first post, then every later post, which stands alone too.
pub(super) async fn ask_data(
    store: &Store,
    made: Option<&Made>,
    retry: Option<&RetryRun>,
) -> Result<AskData, PipelineError> {
    let mut data = AskData::default();
    let Some((made, project)) = made
        .filter(|made| planned(made))
        .and_then(|made| Some((made, made.project.clone()?)))
    else {
        return Ok(data);
    };
    data.mode = if !store.account_introduced().await? {
        PostMode::Account
    } else if !store.project_introduced(&project).await? {
        PostMode::Project
    } else {
        PostMode::Normal
    };
    if data.mode == PostMode::Account {
        data.projects = store
            .projects()
            .await?
            .into_iter()
            .filter(|project| project.status == "active" && project.may_post)
            .map(|project| (project.name, project.summary))
            .collect();
    }
    data.project = Some(project);
    data.before = store.recent_retry_reasons(ASKED_BEFORE + 1).await?;
    data.corrections = store.recent_corrections(CORRECTIONS).await?;
    data.recent_shapes = store.recent_shapes(RECENT_SHAPES).await?;
    if let Some(retry) = retry {
        data.before.retain(|reason| *reason != retry.reason);
        data.reason = Some(retry.reason.clone());
        if let Some(story_id) = made.story_id {
            let plan = store.retry_prior_plan(retry.id).await?;
            let versions = store.story_versions(story_id).await?;
            data.earlier = earlier_of(plan.as_ref(), &versions);
        }
    }
    data.before.truncate(ASKED_BEFORE);
    Ok(data)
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
    /// The first lines it was offered with and which one it opens with, for its notes.
    first_line: String,
}

impl Entry {
    /// The writer's note, then who the reviewer said would forward it.
    fn notes(&self) -> String {
        let mut notes = self.take.why.clone();
        if let Some(review) = &self.review {
            let sent_to = if review.sent_to.is_empty() {
                "nobody named, so shareability is capped at 3"
            } else {
                &review.sent_to
            };
            if !notes.is_empty() {
                notes.push('\n');
            }
            notes.push_str("sent to: ");
            notes.push_str(sent_to);
        }
        if !self.first_line.is_empty() {
            if !notes.is_empty() {
                notes.push('\n');
            }
            notes.push_str(&self.first_line);
        }
        notes
    }

    fn stored(&self) -> NewVersion {
        NewVersion {
            angle: self.take.angle.clone(),
            format: self.take.version.format.clone(),
            text: self.take.version.text.clone(),
            why: self.notes(),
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
            self.taken = match self.app_screen(text).await {
                Some(file) => Some(file),
                None => self.screenshot().await,
            };
        }
        self.taken.clone()
    }

    /// For an Asterick story, the screen of the app the post is about, taken only now that the
    /// plan says the post needs a picture.
    async fn app_screen(&self, text: &str) -> Option<MediaFile> {
        let config = shiplog::shots::published()?;
        if !self
            .made
            .project
            .as_deref()
            .is_some_and(|project| project.eq_ignore_ascii_case("asterick"))
        {
            return None;
        }
        let screen = shiplog::shots::screen_for(&format!("{}\n{text}", self.made.thinking))
            .unwrap_or(shiplog::shots::Screen::Automation);
        let never = self.store.never_mention().await.ok()?;
        let name = format!("story-{}-{}", self.story_id, screen.name());
        match shiplog::shots::capture(config, screen, &name, &never).await {
            Ok(file) => Some(file),
            Err(error) => {
                tracing::warn!(%error, "no screenshot of the app");
                None
            }
        }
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
    let projects: Vec<&str> = writing
        .ask
        .projects
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    checks::check_for(
        &version.text,
        &version.specifics,
        (writing.source, write::PROFILE),
        &writing.guidance.style,
        &projects,
    )
    .map_err(|reason| reason.to_string())?;
    checks::check_subject(&version.text).map_err(|reason| reason.to_string())?;
    if let Some(reason) = privacy::violation(&version.text, writing.never) {
        return Err(reason);
    }
    craft::humanized(&version.text)?;
    lifts_his_words(&version.text, writing.guidance)?;
    craft::introduced(&version.text, &writing.ask)
}

/// A version that shares [`crate::engine::moves::LIFTED_WORDS`] words in a row with a line of his it was shown
/// stamped his words instead of making his move.
fn lifts_his_words(text: &str, guidance: &Guidance) -> Result<(), String> {
    match crate::engine::moves::lifted(text, &guidance.moves) {
        Some(line) => Err(format!(
            "lifts {} words in a row from a line of his it was shown (\"{line}\"): make his move, not his words",
            crate::engine::moves::LIFTED_WORDS
        )),
        None => Ok(()),
    }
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
    match craft::plan(model, writing.source, &pictures, &writing.ask).await {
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
                Line::new(None, "about", summary.changed.clone()),
                Line::new(None, "the tension", summary.why_care.clone()),
                Line::new(None, "the one fact", summary.number.clone()),
                Line::new(None, "context", summary.intro.clone()),
                Line::new(None, "leave out", plan.leave_out.clone()),
                Line::new(None, "send to", plan.send_to.clone()),
                Line::new(None, "picture", summary.picture.clone()),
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
    let hooks: Vec<Hooks> = passing
        .iter()
        .map(|index| {
            let take = &entries[*index].take;
            Hooks::of(&take.version.text, &take.hooks, writing.source)
        })
        .collect();
    let lines_offered: Vec<Vec<String>> = hooks.iter().map(|hooks| hooks.lines.clone()).collect();
    let step = trace::begin(Kind::Checks).await;
    let reviews = match review::review_hooked(
        model,
        writing.source,
        &versions,
        &lines_offered,
        writing.guidance,
    )
    .await
    {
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
        if let Some(hooks) = hooks.get(place) {
            entry.first_line = pick_first_line(entry, hooks, review.best_hook, writing);
        }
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

/// Opens the version with the first line the reviewer picked, unless the swapped post fails a
/// check, and says which of the lines it was offered it opens with.
fn pick_first_line(
    entry: &mut Entry,
    hooks: &Hooks,
    pick: Option<usize>,
    writing: &Writing<'_>,
) -> String {
    if hooks.offered() <= 1 {
        return String::new();
    }
    let mut note = format!("first lines ({} offered):", hooks.offered());
    for (number, line) in hooks.lines.iter().enumerate() {
        let _ = write!(note, "\n{number}. {line}");
    }
    for (line, why) in &hooks.dropped {
        let _ = write!(note, "\n- dropped, {why}: {line}");
    }
    let chosen = pick
        .filter(|pick| *pick > 0)
        .and_then(|pick| Some((pick, hooks.lines.get(pick)?)));
    let Some((pick, line)) = chosen else {
        note.push_str("\nopens with 0, its own");
        return note;
    };
    let swapped = Version {
        text: hook::with_first_line(&entry.take.version.text, line),
        ..entry.take.version.clone()
    };
    match check_one(&swapped, writing) {
        Ok(()) => {
            entry.take.version = swapped;
            let _ = write!(note, "\nopens with {pick}, the reviewer's pick");
        }
        Err(reason) => {
            let _ = write!(
                note,
                "\nthe reviewer picked {pick}, but the post with it failed a check ({reason}), so it opens with 0, its own"
            );
        }
    }
    note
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
        ask: writing.ask,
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
            first_line: String::new(),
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
    if writing.ask.mode == PostMode::Account && store.account_intro_pending(story_id).await? {
        return Ok(Some(
            "it waits: the account's intro post has not gone out yet, and no project post goes first"
                .to_owned(),
        ));
    }
    let plan = match plan_step(model, writing, made).await? {
        Planned::Skip(reason) => return Ok(Some(reason)),
        Planned::Plan(plan) => plan,
    };
    store
        .save_story_plan(story_id, plan.summary.clone())
        .await?;
    if let Some((retry, _)) = writing.retry {
        store.save_retry_plan(retry, plan.summary.clone()).await?;
    }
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
            .save_retry_versions(
                story_id,
                (writing.retry.map_or(0, |(_, round)| round), number),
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
        let editor_note = writing.ask.editor_note();
        let asked = ask_editor(
            model,
            store,
            story_id,
            source,
            &texts,
            (Some(&picture), &editor_note),
        )
        .await?;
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

/// Writes the story again with his reason first: the plan and every version, through the same
/// checks, editor and bar. A waiting or held draft is replaced by the new pick. A post already
/// scheduled on X is left alone: the new pick is held, and the retry says which one is still
/// there.
///
/// # Errors
/// The retry is not there, the story cannot be written, or the model could not answer.
pub async fn retry_story(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    skills: &SkillLibrary,
    retry_id: i64,
) -> Result<super::Report, PipelineError> {
    let retry = store.story_retry(retry_id).await?;
    let story_id = retry.story_id;
    let run = RetryRun {
        id: retry.id,
        round: retry.round,
        reason: retry.reason,
    };
    let old = store.open_story_drafts(story_id).await?;
    let stage = store.story_stage(story_id).await?;
    let result = super::run(model, http, store, skills, story_id, Some(&run)).await;
    let report = match result {
        Ok(report) => report,
        Err(error) => {
            store
                .finish_retry(retry_id, Some(error.to_string()), None)
                .await?;
            return Err(error);
        }
    };
    let mut held = None;
    if !report.drafts.is_empty() {
        match stage {
            XStage::Open => store.replace_drafts(old).await?,
            XStage::Scheduled(on_x) => {
                // X is not touched: the old post stays scheduled there, and this one waits.
                for draft in &report.drafts {
                    store.hold_draft(*draft, true).await?;
                }
                held = Some(on_x);
            }
            XStage::Out => {}
        }
    }
    store
        .finish_retry(retry_id, report.skipped.clone(), held)
        .await?;
    Ok(report)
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
    let learned = store.learned_prompt_for("original", topic, true).await?;
    let guidance = Guidance::load(store, "original", topic, &[])
        .await?
        .with_voice_lines(store, &source)
        .await?
        .with_moves(
            store,
            crate::engine::moves::For::Post,
            &source,
            &format!("story:{story_id}:again:{}", old.id),
        )
        .await?;
    let never = store.never_mention().await?;
    let summary = store.story_plan(story_id).await?.unwrap_or_default();
    let made = store.made_for_story(story_id).await?;
    let retries = store.story_retries(story_id).await?;
    let project = made.and_then(|made| made.project);
    let asked = AskData {
        mode: PostMode::parse(&summary.mode),
        project,
        reason: retries.last().map(|retry| retry.reason.clone()),
        ..AskData::default()
    };
    let plan = Plan {
        summary,
        leave_out: String::new(),
        send_to: String::new(),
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
        .filter(|version| version.round == old.round && version.retry == old.retry)
        .map(|version| version.text.clone())
        .collect();
    let feedback = if old.reason.is_empty() {
        String::new()
    } else {
        format!("The version being replaced fell short: {}", old.reason)
    };
    let brief = Brief {
        playbook: &playbook,
        learned: &learned.text,
        feedback: &feedback,
        guidance: &guidance,
        ask: asked.ask(),
    };
    let take = again_step(model, &source, &plan, &others, &brief).await?;
    let mut new = judged_alone(
        model,
        (&source, &guidance, &never),
        &asked.ask(),
        take,
        &others,
    )
    .await?;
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
    ask: &Ask<'_>,
    take: Take,
    others: &[String],
) -> Result<NewVersion, PipelineError> {
    let text = &take.version.text;
    let projects: Vec<&str> = ask.projects.iter().map(|(name, _)| name.as_str()).collect();
    let check = checks::check_for(
        text,
        &take.version.specifics,
        (source, write::PROFILE),
        &guidance.style,
        &projects,
    )
    .map_err(|reason| reason.to_string())
    .and_then(|()| checks::check_subject(text).map_err(|reason| reason.to_string()))
    .and_then(|()| privacy::violation(text, never).map_or(Ok(()), Err))
    .and_then(|()| craft::humanized(text))
    .and_then(|()| lifts_his_words(text, guidance))
    .and_then(|()| craft::introduced(text, ask));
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

    const MEASURED: &str = "Cut the system prompt in Asterick (my local AI app) from 4,000 to 1,155 tokens\n\ndrafts on my local model went from 40 s to 12 s";
    /// The same story told without saying what Asterick is.
    const BARE: &str = "Cut Asterick's system prompt from 4,000 to 1,155 tokens\n\ndrafts on my local model went from 40 s to 12 s";
    const QUESTION: &str = "Asterick, my local AI app, waited 40 s on every draft. the system prompt was 4,000 tokens\n\nwhat do you guys keep in yours?";
    const HYPE: &str = "Huge day for Asterick, the system prompt is 1,155 tokens now";
    const AGAIN: &str = "Asterick (my local AI app) drafts in 12 s now. the fix was deleting text from a 4,000 token system prompt";
    const ACCOUNT: [&str; 3] = [
        "I'm a backend dev building local-first ai tools in public\n\nasterick (my local AI workbench) drafts my posts on a laptop gpu, a draft went from 40 s to 12 s\nportfolio (my personal site) is the small one\n\nwhat are you building locally?",
        "Backend dev here, building in public\n\nasterick (my local AI workbench) is the one i work on. portfolio (my personal site) is the other\n\nasterick drafts took 40 s once, not sure which to write about",
        "Who am i? a backend dev who builds local-first ai tools\n\nasterick (my local AI workbench) and portfolio (my personal site) are what i am building right now\n\nthe one proof so far is 12 s per draft",
    ];
    /// What the writer gives when he asked for the story again.
    const RETRIED: [&str; 3] = [
        "Asterick (my local AI workbench) used to wait 40 s on every draft\n\nnow it takes 12 s after cutting the system prompt from 4,000 to 1,155 tokens",
        "Anyone running a local model knows the wait. Asterick (my local AI workbench) read 4,000 tokens of system prompt before every draft, now it reads 1,155\n\nwhat do you keep in yours?",
        "Still not sure why the system prompt in Asterick (my local AI workbench) was so big\n\ncutting it to 1,155 tokens was the whole fix",
    ];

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
        /// Write the account's introduction.
        account: bool,
        /// Leave what the project is out of the first version.
        bare: bool,
        /// The plan says the post needs its picture.
        pictured: bool,
        /// Every prompt asked: the system prompt and the message.
        prompts: std::sync::Mutex<Vec<(String, String)>>,
        /// The other first lines the writer offers with every version.
        hooks: Vec<&'static str>,
        /// The first line the reviewer picks for every draft.
        best_hook: Option<usize>,
    }

    impl Script {
        fn picking(choice: Option<usize>) -> Self {
            Self {
                choice,
                critique: "",
                plans: AtomicUsize::new(0),
                writes: AtomicUsize::new(0),
                edits: AtomicUsize::new(0),
                account: false,
                bare: false,
                pictured: false,
                prompts: std::sync::Mutex::default(),
                hooks: Vec::new(),
                best_hook: None,
            }
        }

        /// The messages sent to the model whose system prompt starts with `system`.
        fn asked(&self, system: &str) -> Vec<String> {
            let prompts = self.prompts.lock().unwrap();
            prompts
                .iter()
                .filter(|(one, _)| one.starts_with(system))
                .map(|(_, asked)| asked.clone())
                .collect()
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
            self.prompts
                .lock()
                .unwrap()
                .push((system.to_string(), asked.to_string()));
            let reply = if system.starts_with("You plan one X post") {
                self.plans.fetch_add(1, Ordering::SeqCst);
                json!({
                    "about": "Asterick's system prompt went from 4,000 to 1,155 tokens",
                    "tension": "anyone running a local model waits on the prompt",
                    "fact": "1,155 tokens: what the local model reads before every draft",
                    "context": "Asterick: his local AI app",
                    "shape": "number", "other_shape": "question",
                    "leave_out": "the settings page",
                    "picture": "the screenshot of the token counter",
                    "needs_picture": self.pictured,
                    "picture_why": "the counter on screen is the proof"
                })
            } else if system.starts_with("You write X posts as Vitthal") {
                self.writes.fetch_add(1, Ordering::SeqCst);
                if asked.contains("Write ONE new version") {
                    json!({"reasoning": "", "posts": [Self::post(0, "story", AGAIN)]})
                } else if self.account {
                    json!({"reasoning": "Three ways in.",
                           "posts": [Self::post(0, "measured", ACCOUNT[0]),
                                     Self::post(1, "question", ACCOUNT[1]),
                                     Self::post(2, "story", ACCOUNT[2])]})
                } else if asked.contains("HIS NOTE") {
                    json!({"reasoning": "Fixed what he said.",
                           "posts": [Self::post(0, "measured", RETRIED[0]),
                                     Self::post(1, "question", RETRIED[1]),
                                     Self::post(2, "story", RETRIED[2])]})
                } else {
                    let posts = [
                        Self::post(0, "measured", if self.bare { BARE } else { MEASURED }),
                        Self::post(1, "question", QUESTION),
                        Self::post(2, "story", HYPE),
                    ]
                    .map(|mut post| {
                        post["hooks"] = json!(self.hooks);
                        post
                    });
                    json!({"reasoning": "The first leads with the number, the second asks.",
                           "posts": posts})
                }
            } else if system.starts_with("You are a blunt X editor") {
                let reviews: Vec<Value> = (0..asked.matches("\nDRAFT ").count())
                    .map(|index| {
                        json!({"index": index, "hook": 9, "specificity": 9, "context": 9,
                               "voice": 9, "shareability": 9, "replyability": 9, "risk": 1,
                               "grounding": 9, "fix": "", "best_hook": self.best_hook,
                               "sent_to": "a dev fighting a slow local model"})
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

    /// A story of `project` that went out. `account` makes it the account's introduction.
    async fn posted(store: &Store, key: &str, project: &str, account: bool) {
        let story_id = store
            .record_made(NewMade {
                kind: "shiplog",
                key: key.into(),
                title: format!("{project}: an earlier post"),
                brief: "Write it as him.".into(),
                facts: vec!["Shipped something".into()],
                not_before: None,
                source_post_id: None,
                media: Vec::new(),
                project: Some(project.into()),
                thinking: String::new(),
            })
            .await
            .unwrap();
        let mode = if account { "account" } else { "normal" };
        store
            .call(move |conn| {
                conn.execute(
                    "INSERT INTO drafts (text, hook_type, status, created_at, story_id)
                     VALUES ('an earlier post', 'measured', 'posted', ?1, ?2)",
                    rusqlite::params![chrono::Utc::now(), story_id],
                )?;
                conn.execute(
                    "INSERT INTO story_plans (story_id, created_at, mode) VALUES (?1, ?2, ?3)",
                    rusqlite::params![story_id, chrono::Utc::now(), mode],
                )?;
                Ok(())
            })
            .await
            .unwrap();
    }

    /// The account and Asterick have both been introduced, so a new post stands alone.
    async fn introduced(store: &Store) {
        posted(store, "shiplog:2026-11-01", "Asterick", true).await;
        posted(store, "shiplog:2026-11-02", "Asterick", false).await;
    }

    async fn drafted(store: &Store, model: &Script) -> (i64, Report) {
        introduced(store).await;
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
        let model = Script {
            pictured: true,
            ..Script::picking(Some(1))
        };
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
        assert_eq!(versions[0].angle, "shape: number");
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

        // The plan's one call on a picture is kept with every version, with the file.
        for version in &versions[..2] {
            assert!(version.needs_picture);
            assert_eq!(version.picture_why, "the counter on screen is the proof");
            assert_eq!(version.picture.as_deref(), Some("C:/shots/tokens.png"));
        }

        // Only the editor's pick became a draft, and it carries the picture.
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!(draft.text, QUESTION);
        assert!(draft.media_query.is_some());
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
    async fn the_writer_is_given_a_brief_not_an_outline() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(Some(1));
        drafted(&store, &model).await;
        let asked = model.asked("You write X posts as Vitthal");
        let first = &asked[0];
        assert!(first.contains("BRIEF\nthe one fact: 1,155 tokens"), "{first}");
        assert!(first.contains("the tension: anyone running a local model"));
        assert!(first.contains("leave out: the settings page"));
        assert!(first.contains("\nVERSIONS\n0. shape: number"));
        assert!(!first.contains("what changed") && !first.contains("ANGLES"));
        // The owner's "about" is his, not the writer's.
        assert!(!first.contains("Asterick's system prompt went from"));
        // The writer is told his rule on play and facts.
        let prompts = model.prompts.lock().unwrap();
        let system = &prompts
            .iter()
            .find(|(system, _)| system.starts_with("You write X posts as Vitthal"))
            .unwrap()
            .0;
        assert!(system.contains("A pose is not a claim."));
        assert!(!system.contains("{{"));
    }

    #[tokio::test]
    async fn an_edit_that_stops_sounding_like_him_does_not_stand() {
        let store = Store::open_in_memory().unwrap();
        let model = Script {
            critique: "cut the last line",
            pictured: true,
            ..Script::picking(Some(0))
        };
        let (story_id, report) = drafted(&store, &model).await;
        assert_eq!(model.edits.load(Ordering::SeqCst), 1);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!(draft.text, MEASURED);
        // The plan says its fact has to be seen, so the story's picture goes out with it.
        assert_eq!(draft.media_query.as_deref(), Some("C:/shots/tokens.png"));
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions[0].text, MEASURED);
        assert_eq!(versions[0].chosen_by.as_deref(), Some("editor"));
    }

    #[tokio::test]
    async fn a_text_only_post_passes_without_a_picture_and_one_that_needs_it_is_dropped() {
        // No file in his clone, no proof picture, and no Comma hook in a test: nothing to show.
        let store = Store::open_in_memory().unwrap();
        introduced(&store).await;
        let story_id = story_with(&store, Vec::new()).await;
        let model = Script {
            pictured: true,
            ..Script::picking(Some(0))
        };
        let skills = SkillLibrary::empty();
        let report = draft_story(&model, &reqwest::Client::new(), &store, &skills, story_id)
            .await
            .unwrap();

        // A post whose fact has to be seen, with no picture to show, is dropped unmarked.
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
        assert_eq!(report.drafts.len(), 0, "{:?}", report.rejected);
        // His own choice of it has no picture to carry, so it waits for him.
        assert!(store.choose_version(versions[0].id).await.unwrap().held);

        // The same story planned as text alone clears the bar and the editor, with no picture.
        let store = Store::open_in_memory().unwrap();
        introduced(&store).await;
        let story_id = story_with(&store, Vec::new()).await;
        let model = Script::picking(Some(1));
        let report = draft_story(&model, &reqwest::Client::new(), &store, &skills, story_id)
            .await
            .unwrap();
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions[1].verdict, "picked");
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!((draft.text.as_str(), draft.media_query), (QUESTION, None));
        let waiting = store.autopilot_post_candidates().await.unwrap();
        assert_eq!((waiting.len(), waiting[0].held), (1, false));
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

    /// The stored first-round version written in `format`.
    async fn first_version(store: &Store, story_id: i64, format: &str) -> StoryVersion {
        store
            .story_versions(story_id)
            .await
            .unwrap()
            .into_iter()
            .find(|version| version.format == format)
            .unwrap()
    }

    #[tokio::test]
    async fn the_reviewers_pick_becomes_the_first_line() {
        const HOOK: &str = "My local AI app Asterick cut its prompt from 4,000 to 1,155 tokens";
        let store = Store::open_in_memory().unwrap();
        let model = Script {
            hooks: vec![HOOK, "about 1,000 tokens gone from my prompt"],
            best_hook: Some(1),
            ..Script::picking(None)
        };
        let (story_id, _) = drafted(&store, &model).await;
        // The reviewer saw the lines that passed, the post's own first.
        let asked = model.asked("You are a blunt X editor");
        let own = "Cut the system prompt in Asterick (my local AI app) from 4,000 to 1,155 tokens";
        assert!(asked[0].contains(&format!("HOOKS\n0. {own}\n1. {HOOK}\n")));
        assert!(!asked[0].contains("about 1,000"));
        let measured = first_version(&store, story_id, "measured").await;
        assert_eq!(
            measured.text,
            format!("{HOOK}\n\ndrafts on my local model went from 40 s to 12 s")
        );
        assert!(measured.why.contains("first lines (3 offered):"), "{}", measured.why);
        assert!(measured.why.contains("dropped, a rounded number"));
        assert!(measured.why.contains("opens with 1, the reviewer's pick"));
    }

    #[tokio::test]
    async fn a_swap_that_breaks_a_check_is_undone() {
        const DASHED: &str = "Cut the prompt from 4,000 to 1,155 tokens \u{2014} drafts fly now";
        let store = Store::open_in_memory().unwrap();
        let model = Script {
            hooks: vec![DASHED],
            best_hook: Some(1),
            ..Script::picking(None)
        };
        let (story_id, _) = drafted(&store, &model).await;
        let measured = first_version(&store, story_id, "measured").await;
        assert_eq!(measured.text, MEASURED);
        assert!(
            measured.why.contains("failed a check") && measured.why.contains("opens with 0"),
            "{}",
            measured.why
        );
    }

    #[tokio::test]
    async fn no_screenshot_unless_the_plan_asks() {
        let store = Store::open_in_memory().unwrap();
        let seeded = store.projects().await.unwrap();
        let asterick = seeded.iter().find(|p| p.name == "Asterick").unwrap().id;
        let patch = crate::store::ProjectPatch {
            link: Some("https://github.com/vishu/asterick".into()),
            ..crate::store::ProjectPatch::default()
        };
        store.update_project(asterick, patch).await.unwrap();
        let story_id = story_with(&store, Vec::new()).await;
        let made = store.made_for_story(story_id).await.unwrap().unwrap();
        let shot = Shot {
            file: std::env::temp_dir().join(format!("asterick-plan-shot-{story_id}.png")),
            asked: AtomicUsize::new(0),
        };
        let entry = |needs_picture: bool| Entry {
            take: Take {
                plan: craft::Angle {
                    format: "number".into(),
                    angle: "shape: number".into(),
                    needs_picture,
                    picture_why: "the counter on screen".into(),
                },
                angle: "shape: number".into(),
                why: String::new(),
                version: Version {
                    format: "number".into(),
                    text: MEASURED.into(),
                    specifics: Vec::new(),
                    media: crate::engine::write::Media::NONE,
                },
                hooks: Vec::new(),
            },
            review: None,
            total: None,
            fail: None,
            picture: None,
            first_line: String::new(),
        };
        let mut pictures = Pictures {
            store: &store,
            story_id,
            made: &made,
            capture: Some(&shot),
            asked: false,
            taken: None,
        };
        // The plan said the words are enough: nothing is captured.
        let mut entries = [entry(false), entry(false)];
        picture_step(&mut pictures, &mut entries).await;
        assert_eq!(shot.asked.load(Ordering::SeqCst), 0);
        assert!(entries.iter().all(|entry| entry.picture.is_none()));
        // The plan asked for one: the page is captured once for the story.
        let mut entries = [entry(true), entry(true)];
        picture_step(&mut pictures, &mut entries).await;
        assert_eq!(shot.asked.load(Ordering::SeqCst), 1);
        assert!(entries.iter().all(|entry| entry.picture.is_some()));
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

    #[tokio::test]
    async fn with_nothing_posted_the_next_story_is_the_account_intro_and_a_project_intro_waits() {
        let store = Store::open_in_memory().unwrap();
        let model = Script {
            account: true,
            ..Script::picking(Some(0))
        };
        let story_id = project_story(&store).await;
        let skills = SkillLibrary::empty();
        let http = reqwest::Client::new();
        let report = draft_story(&model, &http, &store, &skills, story_id)
            .await
            .unwrap();

        // The plan was told it is the account's introduction, with the projects he builds.
        let plan_asked = &model.asked("You plan one X post")[0];
        assert!(plan_asked.contains("MODE: intro: account"), "{plan_asked}");
        assert!(plan_asked.contains("- Portfolio:"), "{plan_asked}");
        assert!(model.asked("You plan one X post")[0].len() > 100);
        let plan = store.story_plan(story_id).await.unwrap().unwrap();
        assert_eq!(plan.mode, "account");
        assert_eq!(report.drafts.len(), 1, "{:?}", report.rejected);
        let draft = store.draft(report.drafts[0]).await.unwrap();
        assert_eq!(draft.text, ACCOUNT[0]);
        let editor_asked = &model.asked("You are the strict final editor")[0];
        assert!(
            editor_asked.contains("account's introduction"),
            "{editor_asked}"
        );

        // The card says so.
        let shown = store
            .bip_stories(chrono::Utc::now() - chrono::TimeDelta::days(1), 5)
            .await
            .unwrap();
        assert_eq!(shown[0].plan.as_ref().unwrap().mode, "account");

        // Another project's story waits: the account intro has not gone out yet.
        let second = story_with_key(&store, "shiplog:2026-12-13").await;
        let waits = draft_story(&model, &http, &store, &skills, second)
            .await
            .unwrap();
        assert_eq!(waits.drafts.len(), 0);
        assert!(waits.skipped.unwrap().contains("waits"));
        assert_eq!(
            model.plans.load(Ordering::SeqCst),
            1,
            "it was not even planned"
        );

        // Once the intro is posted, the next story is the project's own intro.
        let posted_draft = report.drafts[0].0;
        store
            .call(move |conn| {
                conn.execute(
                    "UPDATE drafts SET status = 'posted' WHERE id = ?1",
                    [posted_draft],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let second_model = Script::picking(Some(0));
        let intro = draft_story(&second_model, &http, &store, &skills, second)
            .await
            .unwrap();
        let asked = &second_model.asked("You plan one X post")[0];
        assert!(asked.contains("first_post: true"), "{asked}");
        assert_eq!(
            store.story_plan(second).await.unwrap().unwrap().mode,
            "project"
        );
        assert_eq!(intro.drafts.len(), 1, "{:?}", intro.rejected);
        let editor_asked = &second_model.asked("You are the strict final editor")[0];
        assert!(
            editor_asked.contains("FIRST POST about Asterick"),
            "{editor_asked}"
        );
        // Posting the account intro did not count as a post about Asterick.
        assert!(!store.project_introduced("Asterick").await.unwrap());
    }

    async fn story_with_key(store: &Store, key: &str) -> i64 {
        store
            .record_made(NewMade {
                kind: "shiplog",
                key: key.into(),
                title: "Asterick: cut the system prompt".into(),
                brief: "Write it as him.".into(),
                facts: vec![
                    "Shipped: cut the system prompt from 4,000 to 1,155 tokens".into(),
                    "Drafts on the local model went from 40 s to 12 s".into(),
                ],
                not_before: None,
                source_post_id: None,
                media: Vec::new(),
                project: Some("Asterick".into()),
                thinking: String::new(),
            })
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_later_post_that_skips_what_the_project_is_fails_and_the_editor_is_told() {
        let store = Store::open_in_memory().unwrap();
        let model = Script {
            bare: true,
            ..Script::picking(Some(0))
        };
        let (story_id, report) = drafted(&store, &model).await;
        assert!(model.asked("You plan one X post")[0].contains("MODE: normal"));
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions[0].verdict, "failed");
        assert!(
            versions[0].reason.contains("without saying what it is"),
            "{}",
            versions[0].reason
        );
        assert_eq!(report.drafts.len(), 1);
        let editor_asked = &model.asked("You are the strict final editor")[0];
        assert!(editor_asked.contains("stands alone"), "{editor_asked}");
        assert!(editor_asked.contains("Reject any candidate that names Asterick"));
    }

    #[tokio::test]
    async fn a_retry_passes_his_reason_into_the_plan_and_the_writer_and_replaces_the_draft() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(Some(1));
        let (story_id, report) = drafted(&store, &model).await;
        let old_draft = report.drafts[0];
        let versions = store.story_versions(story_id).await.unwrap();
        // An earlier edit of his is one of the corrections the prompts are shown.
        store
            .edit_version(
                versions[0].id,
                "Asterick (my local AI app) got a shorter prompt".into(),
            )
            .await
            .unwrap();

        let short = store.begin_retry(story_id, "too generic".into()).await;
        assert!(short.is_err(), "a reason needs a few words");
        let reason = "nobody knows what this project is";
        let retry = store.begin_retry(story_id, reason.into()).await.unwrap();
        assert_eq!(retry.round, 1);
        let (http, skills) = (reqwest::Client::new(), SkillLibrary::empty());
        let done = retry_story(&model, &http, &store, &skills, retry.id)
            .await
            .unwrap();

        // The reason leads the plan's message and the writer's, with what he did not like.
        let plan_asked = model.asked("You plan one X post");
        let writer_asked = model.asked("You write X posts as Vitthal");
        for asked in [&plan_asked[1], &writer_asked[1]] {
            assert!(asked.contains("HIS NOTE"), "{asked}");
            assert!(asked.contains(reason), "{asked}");
            assert!(asked.contains("WHAT HE DIDN'T LIKE"), "{asked}");
            assert!(
                asked.contains("Asterick, my local AI app, waited 40 s"),
                "{asked}"
            );
            assert!(asked.contains("HIS CORRECTIONS"), "{asked}");
            assert!(asked.contains("got a shorter prompt"), "{asked}");
        }
        assert!(!plan_asked[0].contains("HIS NOTE"));
        let editor_asked = model.asked("You are the strict final editor");
        assert!(editor_asked[1].contains(reason));

        // The new versions are kept under the retry, the old ones stay, and the draft is new.
        assert_eq!(done.drafts.len(), 1, "{:?}", done.rejected);
        let versions = store.story_versions(story_id).await.unwrap();
        assert_eq!(versions.iter().filter(|v| v.retry == 0).count(), 3);
        let now: Vec<&str> = versions
            .iter()
            .filter(|v| v.retry == 1)
            .map(|v| v.text.as_str())
            .collect();
        assert_eq!(now, RETRIED);
        let old = store.draft(old_draft).await.unwrap();
        assert_eq!(old.status, crate::store::DraftStatus::Rejected);
        let open = store.open_story_drafts(story_id).await.unwrap();
        assert_eq!(open, done.drafts);
        let shown = store
            .bip_stories(chrono::Utc::now() - chrono::TimeDelta::days(1), 5)
            .await
            .unwrap();
        let retries = &shown[0].retries;
        assert_eq!((retries.len(), retries[0].reason.as_str()), (1, reason));
        assert!(retries[0].finished_at.is_some() && retries[0].plan.is_some());
        assert_eq!(retries[0].held_for_x, None);

        // The reason is a lesson for later project posts, and the plan sees it as asked before.
        let learned = store.learned_prompt("original", "").await.unwrap();
        assert!(
            learned.text.contains("he asked for a retry: nobody knows"),
            "{}",
            learned.text
        );
        assert_eq!(store.recent_retry_reasons(5).await.unwrap(), [reason]);
    }

    #[tokio::test]
    async fn a_scheduled_story_is_retried_held_and_x_is_left_alone() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(Some(1));
        let (story_id, report) = drafted(&store, &model).await;
        let old_draft = report.drafts[0];
        let at = chrono::Utc::now() + chrono::TimeDelta::hours(5);
        let log: i64 = store
            .call(move |conn| {
                conn.execute(
                    "UPDATE drafts SET status = 'approved' WHERE id = ?1",
                    [old_draft.0],
                )?;
                conn.execute(
                    "INSERT INTO autopilot_log (channel, draft_id, story_id, text, mode, checks,
                                                status, scheduled_for, acted_at)
                     VALUES ('posts', ?1, ?2, 'old', 'post', '[]', 'scheduled', ?3, ?3)",
                    rusqlite::params![old_draft.0, story_id, at],
                )?;
                Ok(conn.last_insert_rowid())
            })
            .await
            .unwrap();

        let retry = store
            .begin_retry(story_id, "the angle is wrong for me".into())
            .await
            .unwrap();
        let (http, skills) = (reqwest::Client::new(), SkillLibrary::empty());
        let done = retry_story(&model, &http, &store, &skills, retry.id)
            .await
            .unwrap();
        assert_eq!(done.drafts.len(), 1, "{:?}", done.rejected);

        // The new draft waits for him; the old one and its scheduled post are as they were.
        let shown = store
            .bip_stories(chrono::Utc::now() - chrono::TimeDelta::days(1), 5)
            .await
            .unwrap();
        let card = &shown[0];
        let new = card.drafts.iter().find(|d| d.id == done.drafts[0]).unwrap();
        assert!(new.held);
        let old = card.drafts.iter().find(|d| d.id == old_draft).unwrap();
        assert_eq!(
            (old.status.as_str(), old.autopilot.as_deref()),
            ("approved", Some("scheduled"))
        );
        let held = card.retries[0].held_for_x.unwrap();
        assert_eq!(held.log_id, log);
        assert_eq!(card.scheduled_on_x.unwrap().log_id, log);

        // Once he cancels it on X, nothing is scheduled and he can release the new one.
        assert!(store.autopilot_cancelled(log).await.unwrap());
        let shown = store
            .bip_stories(chrono::Utc::now() - chrono::TimeDelta::days(1), 5)
            .await
            .unwrap();
        assert!(shown[0].scheduled_on_x.is_none());
    }

    #[tokio::test]
    async fn a_posted_story_refuses_a_retry() {
        let store = Store::open_in_memory().unwrap();
        let model = Script::picking(Some(1));
        let (story_id, report) = drafted(&store, &model).await;
        let draft = report.drafts[0].0;
        store
            .call(move |conn| {
                conn.execute("UPDATE drafts SET status = 'posted' WHERE id = ?1", [draft])?;
                Ok(())
            })
            .await
            .unwrap();
        let refused = store
            .begin_retry(story_id, "nobody knows what this is".into())
            .await;
        assert!(matches!(refused, Err(crate::store::StoreError::Invalid(_))));
        let shown = store
            .bip_stories(chrono::Utc::now() - chrono::TimeDelta::days(1), 5)
            .await
            .unwrap();
        assert!(shown[0].retry_blocked.is_some());
        assert!(shown[0].retries.is_empty());
    }
}
