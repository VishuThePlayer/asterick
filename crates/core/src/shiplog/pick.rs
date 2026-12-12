//! Picks the one story of a day: a concrete thing shipped or learned, with a number or a visible
//! result. A day with only chores, or with nothing to show for it, gives no story.

use std::sync::LazyLock;

use regex::Regex;

use super::collect::{Change, Work};
use crate::store::MediaFile;

/// Changes this small are chores whatever their subject says.
const MIN_LINES: i64 = 5;
const MAX_CHANGES: usize = 5;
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
}

static CHORE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(merge|wip|fmt|format|bump|chore|lint|clippy|rustfmt|readme|docs?:|record where|update (the )?readme|rename|revert|tidy|cleanup|clean up|minor)\b|\b(typos?|cargo fmt|formatting|whitespace)\b",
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
    let real: Vec<&Change> = work
        .changes
        .iter()
        .filter(|change| !is_chore(change))
        .collect();
    if real.is_empty() {
        return None;
    }
    let numbered = !work.numbers.is_empty() || real.iter().any(|change| has_digit(&change.subject));
    let visible = !work.media.is_empty();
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
    // The headline is the change that carries a number, else the largest.
    let headline = real
        .iter()
        .find(|change| has_digit(&change.subject))
        .or_else(|| {
            real.iter()
                .max_by_key(|change| change.added + change.removed)
        })
        .map_or_else(String::new, |change| change.subject.clone());
    let mut facts = vec![if work.summary.trim().is_empty() {
        format!("{} is a project he is building.", work.project)
    } else {
        format!("{} is his project: {}", work.project, work.summary.trim())
    }];
    let (added, removed) = real.iter().fold((0, 0), |(added, removed), change| {
        (added + change.added, removed + change.removed)
    });
    facts.push(format!(
        "That day in {}: {} commits, {added} lines added and {removed} removed.",
        work.project,
        real.len()
    ));
    for change in real.iter().take(MAX_CHANGES) {
        facts.push(format!("Shipped: {}", change.subject));
    }
    for number in work.numbers.iter().take(MAX_NUMBERS) {
        facts.push(format!("Measured: {number}"));
    }
    Ok(Story {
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
        assert_eq!(story.title, "Vider: Render 4 s of animation in 0.93 s");
        assert_eq!(story.facts[0], "Vider is his project: Vider does a thing.");
        assert!(
            story
                .facts
                .iter()
                .any(|fact| fact == "Measured: 8 of 9 first-try passes")
        );
        assert!(!story.facts.iter().any(|fact| fact.contains("typo")));
        assert_eq!(story.media.len(), 2);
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
