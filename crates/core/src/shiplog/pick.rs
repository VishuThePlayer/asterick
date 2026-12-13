//! Picks the one story of a day: a concrete thing shipped or learned, with a number or a visible
//! result. A day with only chores, or with nothing to show for it, gives no story.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use super::collect::{Change, Work};
use crate::store::MediaFile;

/// Changes this small are chores whatever their subject says.
const MIN_LINES: i64 = 5;
const MAX_CHANGES: usize = 5;
/// Shipped lines a story's facts keep, after the lines that surprise.
const MAX_SHIPPED: usize = 3;
/// A day with no number is still a story with this many real changes and a picture to show.
const PICTURED_DAY: usize = 3;
const MAX_NUMBERS: usize = 4;

/// The story the day's drafts are written from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Story {
    pub project: String,
    pub title: String,
    /// What the project is, in his words, so a stranger understands the post.
    pub summary: String,
    pub facts: Vec<String>,
    pub media: Vec<MediaFile>,
    /// Why this one won, for the timeline.
    pub why: String,
    /// The same in plain words, with what was cut and why: what the page shows as Claude's
    /// thinking about the pick.
    pub thinking: String,
}

/// One project's stretch as it stood when the story was chosen.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Candidate {
    pub project: String,
    /// Changes that are more than chores.
    pub real_changes: usize,
    /// The subjects of the biggest real changes: what changed.
    pub changes: Vec<String>,
    /// Sentences with a number in them: the number.
    pub numbers: Vec<String>,
    /// The pictures he has for it.
    pub media: Vec<MediaFile>,
    pub score: Option<f64>,
    /// `picked`, `cut` (real work, but another project's was stronger) or `nothing`.
    pub verdict: &'static str,
    pub note: String,
}

static CHORE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:(?:merge|wip|fmt|format|bump|chore|lint|clippy|rustfmt|readme|record where|update (?:the )?readme|rename|revert|tidy|cleanup|clean up|minor)\b|docs?(?:\(.*?\))?:|chore(?:\(.*?\))?:)|\b(?:typos?|cargo fmt|formatting|whitespace)\b",
    )
    .ok()
});

#[must_use]
pub fn is_chore(change: &Change) -> bool {
    change.added + change.removed < MIN_LINES
        || CHORE
            .as_ref()
            .is_some_and(|chore| chore.is_match(&change.subject))
}

fn has_digit(text: &str) -> bool {
    text.chars().any(|c| c.is_ascii_digit())
}

/// How strong a project's stretch is as a post, or `None` when it has nothing real to show.
fn strength(work: &Work) -> Option<(f64, Vec<&Change>)> {
    let mut real: Vec<&Change> = work
        .changes
        .iter()
        .filter(|change| !is_chore(change))
        .collect();
    // The biggest changes say what the stretch was, not the newest; a number only breaks a tie.
    real.sort_by_key(|change| {
        (
            std::cmp::Reverse(change.added + change.removed),
            !has_digit(&change.subject),
        )
    });
    if real.is_empty() {
        return None;
    }
    let numbered = !work.numbers.is_empty()
        || !work.before_after.is_empty()
        || real.iter().any(|change| has_digit(&change.subject));
    let visible = !work.media.is_empty() || (work.pageable && real.len() >= PICTURED_DAY);
    if !numbered && !visible {
        return None;
    }
    let lines: i64 = real
        .iter()
        .map(|change| change.added + change.removed)
        .sum();
    let lines = f64::from(u32::try_from(lines.max(1)).unwrap_or(u32::MAX));
    let count = f64::from(u32::try_from(real.len().min(6)).unwrap_or(6));
    let score =
        count + if numbered { 3.0 } else { 0.0 } + if visible { 2.0 } else { 0.0 } + lines.log10();
    Some((score, real))
}

/// Every project's stretch with its verdict: the strongest is picked, the others say why they
/// were cut. Nothing here depends on a model.
#[must_use]
pub fn candidates(days: &[Work]) -> Vec<Candidate> {
    let strengths: Vec<Option<(f64, Vec<&Change>)>> = days.iter().map(strength).collect();
    let best = strengths
        .iter()
        .enumerate()
        .filter_map(|(index, found)| found.as_ref().map(|(score, _)| (index, *score)))
        .max_by(|left, right| left.1.total_cmp(&right.1));
    days.iter()
        .zip(&strengths)
        .enumerate()
        .map(|(index, (work, found))| {
            let mut changes: Vec<&Change> = found
                .as_ref()
                .map_or_else(Vec::new, |(_, real)| real.clone());
            changes.sort_by_key(|change| std::cmp::Reverse(change.added + change.removed));
            let (verdict, note) = match (found, best) {
                (Some((score, _)), Some((winner, _))) if winner == index => {
                    ("picked", format!("the strongest of the day, {score:.1}"))
                }
                (Some((score, _)), Some((_, top))) => (
                    "cut",
                    format!(
                        "real work ({score:.1}), but another project's was stronger ({top:.1})"
                    ),
                ),
                _ if work.changes.is_empty() => ("nothing", "no commits".to_owned()),
                _ if work.changes.iter().all(is_chore) => ("nothing", "only chores".to_owned()),
                _ => (
                    "nothing",
                    "no number and nothing to show for the changes".to_owned(),
                ),
            };
            Candidate {
                project: work.project.clone(),
                real_changes: found.as_ref().map_or(0, |(_, real)| real.len()),
                changes: changes
                    .iter()
                    .take(MAX_CHANGES)
                    .map(|change| change.subject.clone())
                    .collect(),
                numbers: work.numbers.iter().take(MAX_NUMBERS).cloned().collect(),
                media: work.media.iter().take(3).cloned().collect(),
                score: found.as_ref().map(|(score, _)| *score),
                verdict,
                note,
            }
        })
        .collect()
}

/// The comparison in plain words.
fn thinking(candidates: &[Candidate], headline: &str) -> String {
    let mut lines = Vec::new();
    for candidate in candidates {
        let numbers = if candidate.numbers.is_empty() {
            "no number".to_owned()
        } else {
            format!("the number \"{}\"", candidate.numbers[0])
        };
        let picture = if candidate.media.is_empty() {
            "no picture".to_owned()
        } else {
            format!("{} picture(s)", candidate.media.len())
        };
        let line = match candidate.verdict {
            "picked" => format!(
                "Picked {}: {}; {} real changes, {numbers}, {picture}. The headline is \"{headline}\".",
                candidate.project, candidate.note, candidate.real_changes
            ),
            "cut" => format!(
                "Cut {}: {}; {} real changes, {numbers}, {picture}.",
                candidate.project, candidate.note, candidate.real_changes
            ),
            _ => format!("Left out {}: {}.", candidate.project, candidate.note),
        };
        lines.push(line);
    }
    lines.join("\n")
}

/// The day's one story, or why there is none.
///
/// # Errors
/// Nothing real happened: no project had a change beyond chores with a number or a visible result.
pub fn pick(days: &[Work]) -> Result<Story, String> {
    let best = days
        .iter()
        .filter_map(|work| strength(work).map(|(score, real)| (work, score, real)))
        .max_by(|left, right| left.1.total_cmp(&right.1));
    let Some((work, score, real)) = best else {
        let changes: usize = days.iter().map(|work| work.changes.len()).sum();
        return Err(if changes == 0 {
            "no commits in any project".to_owned()
        } else {
            format!(
                "{changes} commits, but only chores or nothing with a number or a visible result"
            )
        });
    };
    // `real` is biggest first: the largest change is the headline.
    let headline = real
        .first()
        .map_or_else(String::new, |change| change.subject.clone());
    let mut facts = vec![if work.summary.trim().is_empty() {
        format!("{} is a project he is building.", work.project)
    } else {
        format!("{} is his project: {}", work.project, work.summary.trim())
    }];
    let (added, removed) = real.iter().fold((0, 0), |(added, removed), change| {
        (added + change.added, removed + change.removed)
    });
    // What a stranger would not expect first: a number that moved, what was wrong, the
    // measurements, the day itself. What shipped comes last, and only a little of it.
    for moved in &work.before_after {
        facts.push(format!("Before/after: {moved}"));
    }
    for problem in &work.problems {
        facts.push(format!("Problem: {problem}"));
    }
    for number in work.numbers.iter().take(MAX_NUMBERS) {
        facts.push(format!("Measured: {number}"));
    }
    facts.push(match &work.day {
        Some(day) => format!("Day: {day}; {added} lines added and {removed} removed."),
        None => format!(
            "Day: {}: {} commits, {added} lines added and {removed} removed.",
            work.project,
            real.len()
        ),
    });
    for change in real.iter().take(MAX_SHIPPED) {
        facts.push(format!("Shipped: {}", change.subject));
    }
    let compared = candidates(days);
    Ok(Story {
        thinking: thinking(&compared, &headline),
        project: work.project.clone(),
        title: format!("{}: {headline}", work.project),
        summary: work.summary.clone(),
        facts,
        media: work.media.iter().take(3).cloned().collect(),
        why: format!(
            "{} beat {} other projects ({score:.1}): {} real changes, {} numbers, {} media files",
            work.project,
            days.len().saturating_sub(1),
            real.len(),
            work.numbers.len(),
            work.media.len()
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(subject: &str, lines: i64) -> Change {
        Change {
            subject: subject.to_owned(),
            added: lines,
            removed: 0,
        }
    }

    fn work(project: &str, changes: Vec<Change>, numbers: &[&str], media: usize) -> Work {
        Work {
            project: project.to_owned(),
            summary: format!("{project} does a thing."),
            changes,
            numbers: numbers.iter().map(|&number| number.to_owned()).collect(),
            media: (0..media)
                .map(|index| MediaFile {
                    project: project.to_owned(),
                    path: format!("C:\\repo\\samples\\{index}.gif"),
                    kind: "gif".to_owned(),
                    why: String::new(),
                })
                .collect(),
            ..Work::default()
        }
    }

    #[test]
    fn a_day_of_chores_or_nothing_gives_no_story() {
        assert_eq!(pick(&[]), Err("no commits in any project".to_owned()));
        let chores = work(
            "Asterick",
            vec![
                change("Fix typo", 2),
                change("cargo fmt", 400),
                change("Bump deps", 30),
            ],
            &["took 3 s"],
            0,
        );
        assert!(pick(&[chores]).unwrap_err().contains("only chores"));
        let vague = work("Relay", vec![change("Refactor the router", 120)], &[], 0);
        assert!(pick(&[vague]).is_err(), "no number and nothing to show");
    }

    #[test]
    fn the_story_with_a_number_and_a_visible_result_wins_and_says_what_the_project_is() {
        let plain = work(
            "Relay",
            vec![
                change("Add per-key rpm limits", 200),
                change("Rotate keys", 80),
            ],
            &["cut 429s by 40%"],
            0,
        );
        let shown = work(
            "Vider",
            vec![
                change("Add GIF export with the X budget", 300),
                change("Render 4 s of animation in 0.93 s", 90),
                change("Fix typo", 1),
            ],
            &["8 of 9 first-try passes"],
            2,
        );
        let story = pick(&[plain, shown]).unwrap();
        assert_eq!(story.project, "Vider");
        assert_eq!(story.title, "Vider: Add GIF export with the X budget");
        assert_eq!(story.facts[0], "Vider is his project: Vider does a thing.");
        assert!(
            story
                .facts
                .iter()
                .any(|fact| fact == "Measured: 8 of 9 first-try passes")
        );
        assert!(!story.facts.iter().any(|fact| fact.contains("typo")));
        assert_eq!(story.media.len(), 2);
        assert!(story.thinking.contains("Picked Vider"));
        assert!(story.thinking.contains("Cut Relay"));
    }

    #[test]
    fn the_biggest_changes_are_listed_not_the_newest() {
        // Newest first, as git lists them.
        let mut changes: Vec<Change> = (0..MAX_CHANGES)
            .map(|index| change(&format!("Small fix {index}"), 20))
            .collect();
        changes.push(change("Three-tab X Manager", 2_400));
        changes.push(change("Cut 7,500 lines", 7_500));
        changes.push(change("Add the safety layer, 9 checks", 2_400));
        let story = pick(&[work("Asterick", changes, &["drafts in 12 s"], 0)]).unwrap();
        assert_eq!(story.title, "Asterick: Cut 7,500 lines");
        let shipped: Vec<&str> = story
            .facts
            .iter()
            .filter_map(|fact| fact.strip_prefix("Shipped: "))
            .collect();
        assert_eq!(
            &shipped[..3],
            [
                "Cut 7,500 lines",
                "Add the safety layer, 9 checks",
                "Three-tab X Manager"
            ]
        );
        assert_eq!(shipped.len(), MAX_SHIPPED);
    }

    #[test]
    fn a_day_of_real_changes_with_a_picture_is_a_story() {
        // Portfolio, 11 Dec: 14 changes, no number, and a visitor globe on its public page.
        let changes: Vec<Change> = ('a'..='n')
            .map(|letter| change(&format!("Globe step {letter}"), 60))
            .collect();
        let mut portfolio = work("Portfolio", changes.clone(), &[], 0);
        assert!(pick(std::slice::from_ref(&portfolio)).is_err());
        portfolio.pageable = true;
        let story = pick(&[portfolio]).unwrap();
        assert_eq!(story.project, "Portfolio");
        // Two real changes are not enough without a number.
        let mut thin = work("Portfolio", changes[..2].to_vec(), &[], 0);
        thin.pageable = true;
        assert!(pick(&[thin]).is_err());
    }

    #[test]
    fn the_facts_lead_with_what_moved_and_what_was_wrong() {
        let mut asterick = work(
            "Asterick",
            vec![change("Cut the system prompt", 400), change("Add a page", 300)],
            &["drafts in 12 s"],
            0,
        );
        asterick.before_after = vec!["the prompt went from 4,000 to 1,155 tokens".to_owned()];
        asterick.problems = vec!["every draft was slow because the prompt was huge".to_owned()];
        asterick.day = Some("Asterick: 2 commits, the first at 09:10 and the last at 23:40".to_owned());
        let story = pick(&[asterick]).unwrap();
        let kinds: Vec<&str> = story.facts[1..]
            .iter()
            .map(|fact| fact.split(':').next().unwrap())
            .collect();
        assert_eq!(kinds, ["Before/after", "Problem", "Measured", "Day", "Shipped", "Shipped"]);
    }

    #[test]
    fn a_docs_commit_is_a_chore() {
        for subject in [
            "docs: log component UI revamp",
            "doc: fix the runbook",
            "docs(runbook): stop first",
            "chore: bump",
            "Merge branch 'x'",
        ] {
            assert!(is_chore(&change(subject, 500)), "{subject}");
        }
        for subject in [
            "Dockerfile for the server",
            "Documented 9 checks in the gate",
        ] {
            assert!(!is_chore(&change(subject, 500)), "{subject}");
        }
    }

    #[test]
    fn candidates_say_what_changed_and_why_each_was_picked_or_cut() {
        let chores = work("Portfolio", vec![change("Fix typo", 2)], &[], 0);
        let strong = work(
            "Asterick",
            vec![change("Cut the prompt to 1,155 tokens", 90)],
            &["1,155 tokens"],
            1,
        );
        let found = candidates(&[chores, strong]);
        assert_eq!(found[0].verdict, "nothing");
        assert_eq!(found[0].note, "only chores");
        assert_eq!(found[1].verdict, "picked");
        assert_eq!(found[1].changes, ["Cut the prompt to 1,155 tokens"]);
        assert_eq!(found[1].numbers, ["1,155 tokens"]);
    }

    #[test]
    fn a_visible_result_alone_is_enough() {
        let story = pick(&[work(
            "Vider",
            vec![change("Add the chalk film", 60)],
            &[],
            1,
        )])
        .unwrap();
        assert_eq!(story.title, "Vider: Add the chalk film");
    }
}
