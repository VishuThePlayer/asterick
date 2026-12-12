//! The copy guard for encores and remixes: a rewrite of a post may keep its idea, never its words.
//!
//! Stricter than the six-word guard every draft passes (`engine::dedupe`): a run of five words in a
//! row, or a third of the draft's three-word phrases, taken from the original makes it a copy.

use std::collections::HashSet;

use crate::xlab::verify::tokens;

const RUN: usize = 5;
const PHRASE: usize = 3;
/// Share of the draft's three-word phrases that may also be in the original.
const MAX_SHARED: f64 = 0.34;

/// Why `draft` copies `original`, or `None` when its wording is its own.
#[must_use]
pub fn copies(draft: &str, original: &str) -> Option<String> {
    let draft = tokens(draft);
    let original = tokens(original);
    let runs: HashSet<String> = original.windows(RUN).map(|run| run.join(" ")).collect();
    if let Some(run) = draft
        .windows(RUN)
        .map(|run| run.join(" "))
        .find(|run| runs.contains(run))
    {
        return Some(format!("repeats \"{run}\" from the original"));
    }
    let phrases: HashSet<String> = original
        .windows(PHRASE)
        .map(|phrase| phrase.join(" "))
        .collect();
    let mine: Vec<String> = draft
        .windows(PHRASE)
        .map(|phrase| phrase.join(" "))
        .collect();
    if mine.is_empty() {
        return None;
    }
    let shared = mine
        .iter()
        .filter(|phrase| phrases.contains(*phrase))
        .count();
    let share = f64::from(u32::try_from(shared).unwrap_or(u32::MAX))
        / f64::from(u32::try_from(mine.len()).unwrap_or(u32::MAX));
    (share > MAX_SHARED).then(|| {
        format!(
            "{shared} of its {} three-word phrases are the original's",
            mine.len()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD_POST: &str = "Asterick now schedules its own posts through the X scheduler and I only watch the list. 3 posts went out today.";

    #[test]
    fn an_encore_that_reuses_the_old_wording_is_a_copy() {
        assert!(
            copies(
                "Update: Asterick now schedules its own posts, 9 this week",
                OLD_POST
            )
            .unwrap()
            .contains("asterick now schedules its own")
        );
        // Reordered, but still mostly the same phrases.
        assert!(copies("i only watch the list. the X scheduler and posts", OLD_POST).is_some());
    }

    #[test]
    fn an_encore_with_the_idea_and_fresh_numbers_passes() {
        assert_eq!(
            copies(
                "A week later: 9 posts went out without me touching X. My job is reading the log.",
                OLD_POST
            ),
            None
        );
    }

    const OUTLIER: &str = "Me buying a MacBook with 128GB of RAM just to run AI models locally :";

    #[test]
    fn a_remix_keeps_the_format_and_drops_the_words() {
        assert!(copies("Me buying a MacBook with 64GB just to run GLM :", OUTLIER).is_some());
        assert_eq!(
            copies(
                "Writing a whole Rust harness so a laptop GPU can draft my tweets :",
                OUTLIER
            ),
            None
        );
    }
}
