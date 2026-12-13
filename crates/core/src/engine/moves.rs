//! How he makes a point: each of his X lines with the move it makes (what he noticed, the stance,
//! where the humour sits, how early he stops). A prompt is shown a handful of them, rotated, so
//! the writers learn his moves instead of stamping his words. The moves are written once, on
//! Sync now; picking and showing them is plain code.

use std::fmt::Write as _;
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::Deserialize;

use super::corpus::{self, Candidate};
use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};
use crate::store::{MovedLine, Store, StoreError};

/// His lines sent to the model in one call.
pub const BATCH: usize = 20;
/// The labels a move may have.
pub const LABELS: [&str; 9] = [
    "observation",
    "complaint",
    "bravado",
    "self-deprecation",
    "deadpan",
    "question",
    "banter",
    "exaggeration",
    "report",
];
/// A prompt shows at least one of these, so play is always on the page.
const PLAYFUL: [&str; 3] = ["bravado", "exaggeration", "banter"];
/// The most lines of one label a prompt shows.
const PER_LABEL: usize = 2;
/// Lines a post prompt and a reply prompt show.
const FOR_POST: usize = 6;
const FOR_REPLY: usize = 8;
/// Shorter lines are blurts ("Wadu heck"), not a move anyone can learn from.
const POST_WORDS: usize = 6;
const REPLY_WORDS: usize = 4;
/// The best-standing lines the two shown are drawn from, so the pair rotates too.
const BEST_POOL: usize = 4;
/// A version sharing this many words in a row with a shown line lifted it.
pub const LIFTED_WORDS: usize = 6;

const ANNOTATE: &str = "Below are real lines Vitthal posted on X, numbered. For each, say in one \
sentence the MOVE it makes: what he noticed, the stance he took, where the humour or force comes \
from, how it is built (how long, where it stops). Describe it so someone could make the same move \
about a different subject. Do not quote the line or praise it. Then one label: observation, \
complaint, bravado, self-deprecation, deadpan, question, banter, exaggeration, report.\nReply with \
JSON only: {\"moves\":[{\"n\":1,\"label\":\"...\",\"move\":\"...\"}]}";

/// What the prompt is for: his originals or his replies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum For {
    Post,
    Reply,
}

impl For {
    fn source(self) -> &'static str {
        match self {
            Self::Post => "x_post",
            Self::Reply => "x_reply",
        }
    }

    fn shown(self) -> usize {
        match self {
            Self::Post => FOR_POST,
            Self::Reply => FOR_REPLY,
        }
    }

    fn min_words(self) -> usize {
        match self {
            Self::Post => POST_WORDS,
            Self::Reply => REPLY_WORDS,
        }
    }
}

/// One line shown with its move.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Move {
    pub label: String,
    pub text: String,
    pub said: String,
}

#[derive(Deserialize)]
struct Annotated {
    #[serde(default)]
    moves: Vec<OneMove>,
}

#[derive(Deserialize)]
struct OneMove {
    n: usize,
    #[serde(default)]
    label: String,
    #[serde(rename = "move", default)]
    said: String,
}

/// Writes the move of up to `calls` batches of his X lines that have none yet. Returns how many
/// lines got one.
///
/// # Errors
/// The store failed, or the model could not answer.
pub async fn annotate(
    model: &dyn ModelClient,
    store: &Store,
    calls: usize,
) -> Result<usize, AnnotateError> {
    let mut written = 0;
    for _ in 0..calls {
        let lines = store.lines_without_moves(BATCH).await?;
        if lines.is_empty() {
            break;
        }
        let mut asked = String::new();
        for (n, (_, text)) in lines.iter().enumerate() {
            let _ = writeln!(asked, "{}. {}", n + 1, text.replace('\n', " / "));
        }
        let messages = [
            Message::System {
                content: ANNOTATE.to_owned(),
            },
            Message::User { content: asked },
        ];
        let reply: Annotated = complete_json(model, &messages, 2_400).await?;
        let mut saved = 0;
        for one in reply.moves {
            let Some((id, _)) = one.n.checked_sub(1).and_then(|at| lines.get(at)) else {
                continue;
            };
            let label = one.label.trim().to_lowercase();
            let said = one.said.trim();
            if said.is_empty() {
                continue;
            }
            let label = if LABELS.contains(&label.as_str()) {
                label
            } else {
                "observation".to_owned()
            };
            store.save_move(*id, label, said.to_owned()).await?;
            saved += 1;
        }
        written += saved;
        // A batch the model answered with nothing usable would be asked again forever.
        if saved == 0 {
            break;
        }
    }
    Ok(written)
}

#[derive(Debug, thiserror::Error)]
pub enum AnnotateError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Write(#[from] WriteError),
}

fn word_count(text: &str) -> usize {
    text.split_whitespace().count()
}

fn has_link(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("http") || lower.contains("www.") || lower.contains(".com/")
}

/// A stable order for one seed: two prompts with different seeds rarely show the same set.
fn rotated(lines: Vec<&MovedLine>, seed: u64) -> Vec<&MovedLine> {
    let mut keyed: Vec<(u64, &MovedLine)> = lines
        .into_iter()
        .map(|line| {
            let mut hasher = DefaultHasher::new();
            (seed, line.id).hash(&mut hasher);
            (hasher.finish(), line)
        })
        .collect();
    keyed.sort_by_key(|(key, _)| *key);
    keyed.into_iter().map(|(_, line)| line).collect()
}

/// The lines a prompt shows: two of the best standing, two nearest to `about`, the rest to cover
/// labels not yet shown. At most two per label, and at least one playful one when he has one.
#[must_use]
pub fn pick(lines: &[MovedLine], kind: For, about: &str, seed: u64) -> Vec<Move> {
    let eligible: Vec<&MovedLine> = lines
        .iter()
        .filter(|line| {
            line.source == kind.source()
                && line.label != "report"
                && word_count(&line.text) >= kind.min_words()
                && !has_link(&line.text)
        })
        .collect();
    let order = rotated(eligible, seed);
    let want = kind.shown();
    let mut chosen: Vec<&MovedLine> = Vec::new();
    let fits = |chosen: &[&MovedLine], line: &MovedLine| {
        !chosen.iter().any(|known| known.id == line.id)
            && chosen
                .iter()
                .filter(|known| known.label == line.label)
                .count()
                < PER_LABEL
    };

    // Two of the best standing, drawn from the best few in the seed's order.
    let mut best: Vec<&MovedLine> = order
        .iter()
        .copied()
        .filter(|line| line.standing.is_some())
        .collect();
    best.sort_by(|a, b| {
        b.standing
            .unwrap_or(0.0)
            .total_cmp(&a.standing.unwrap_or(0.0))
    });
    best.truncate(BEST_POOL);
    let best_ids: Vec<i64> = best.iter().map(|line| line.id).collect();
    for line in order.iter().filter(|line| best_ids.contains(&line.id)) {
        if chosen.len() < 2 && fits(&chosen, line) {
            chosen.push(line);
        }
    }

    // Two nearest to what the post is about.
    let candidates: Vec<Candidate> = order
        .iter()
        .map(|line| Candidate {
            tone: corpus::X_TONE.to_owned(),
            text: line.text.clone(),
            context: None,
        })
        .collect();
    let mut near = 0;
    for candidate in corpus::closest(&candidates, about) {
        if near == 2 {
            break;
        }
        if let Some(line) = order.iter().find(|line| line.text == candidate.text)
            && fits(&chosen, line)
        {
            chosen.push(line);
            near += 1;
        }
    }

    // The rest cover labels not shown yet, then anything that still fits.
    for line in &order {
        if chosen.len() >= want {
            break;
        }
        if !chosen.iter().any(|known| known.label == line.label) && fits(&chosen, line) {
            chosen.push(line);
        }
    }
    for line in &order {
        if chosen.len() >= want {
            break;
        }
        if fits(&chosen, line) {
            chosen.push(line);
        }
    }
    chosen.truncate(want);

    // At least one line of play, when he has one.
    if !chosen
        .iter()
        .any(|line| PLAYFUL.contains(&line.label.as_str()))
        && let Some(play) = order
            .iter()
            .find(|line| PLAYFUL.contains(&line.label.as_str()))
    {
        if chosen.len() >= want {
            chosen.pop();
        }
        chosen.push(play);
    }
    chosen
        .into_iter()
        .map(|line| Move {
            label: line.label.clone(),
            text: line.text.trim().to_owned(),
            said: line.said.trim().to_owned(),
        })
        .collect()
}

/// The block a prompt reads in place of his phrases.
#[must_use]
pub fn render(moves: &[Move]) -> String {
    if moves.is_empty() {
        return String::new();
    }
    let mut block =
        String::from("HOW HE MAKES A POINT (real lines of his, each with the move it makes)\n");
    for one in moves {
        let _ = writeln!(
            block,
            "- [{}] \"{}\"\n  move: {}",
            one.label,
            one.text.replace('\n', " / "),
            one.said
        );
    }
    block.push_str(
        "Learn the moves: what he notices, where the joke sits, how early he stops. Never reuse \
         his words, his openers or his catchphrases.\n",
    );
    block
}

fn plain_words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The shown line `text` lifts [`LIFTED_WORDS`] words in a row from, if any.
#[must_use]
pub fn lifted<'a>(text: &str, moves: &'a [Move]) -> Option<&'a str> {
    let words = plain_words(text);
    if words.len() < LIFTED_WORDS {
        return None;
    }
    moves.iter().map(|one| one.text.as_str()).find(|line| {
        let theirs = plain_words(line);
        theirs
            .windows(LIFTED_WORDS)
            .any(|run| words.windows(LIFTED_WORDS).any(|ours| ours == run))
    })
}

/// A seed from a story or post id.
#[must_use]
pub fn seed_of(key: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(id: i64, source: &str, label: &str, text: &str, standing: Option<f64>) -> MovedLine {
        MovedLine {
            id,
            source: source.to_owned(),
            text: text.to_owned(),
            label: label.to_owned(),
            said: format!("move {id}: he says the plain thing, then stops"),
            standing,
        }
    }

    fn his_lines() -> Vec<MovedLine> {
        let labels = [
            "observation",
            "complaint",
            "bravado",
            "self-deprecation",
            "deadpan",
            "question",
            "banter",
            "exaggeration",
        ];
        let mut lines: Vec<MovedLine> = (0..24)
            .map(|id| {
                line(
                    id,
                    "x_post",
                    labels[usize::try_from(id).unwrap() % labels.len()],
                    &format!("line {id} about the build and the laptop and the gpu fans"),
                    Some(f64::from(u32::try_from(id).unwrap())),
                )
            })
            .collect();
        lines.push(line(100, "x_post", "banter", "Wadu heck", Some(99.0)));
        lines.push(line(
            101,
            "x_post",
            "observation",
            "read this https://x.com/a long enough line here",
            Some(98.0),
        ));
        lines.push(line(
            102,
            "x_post",
            "report",
            "shipped the new settings page for the app today",
            Some(97.0),
        ));
        lines
    }

    #[test]
    fn moves_are_shown_with_the_move_not_as_phrases() {
        let moves = pick(&his_lines(), For::Post, "the gpu fans", 7);
        assert_eq!(moves.len(), 6);
        let block = render(&moves);
        assert!(block.starts_with("HOW HE MAKES A POINT"));
        assert!(block.contains("\n  move: move "));
        assert!(block.contains("Never reuse his words"));
        assert!(!block.contains("Words he reuses") && !block.contains("Formats:"));
        // At most two of a label, and some play.
        for label in LABELS {
            assert!(moves.iter().filter(|one| one.label == label).count() <= PER_LABEL);
        }
        assert!(
            moves
                .iter()
                .any(|one| PLAYFUL.contains(&one.label.as_str()))
        );
        // Replies show eight, from his replies only.
        let mut replies = his_lines();
        for one in &mut replies {
            one.source = "x_reply".to_owned();
        }
        assert_eq!(pick(&replies, For::Reply, "x", 1).len(), 8);
        assert_eq!(pick(&replies, For::Post, "x", 1).len(), 0);
    }

    #[test]
    fn a_blurt_is_never_a_style_reference() {
        for seed in 0..40 {
            let moves = pick(&his_lines(), For::Post, "wadu heck", seed);
            assert!(moves.iter().all(|one| one.text != "Wadu heck"), "{seed}");
            assert!(moves.iter().all(|one| !one.text.contains("https")));
            assert!(moves.iter().all(|one| one.label != "report"));
        }
    }

    #[test]
    fn two_stories_do_not_get_the_same_six_lines() {
        let lines = his_lines();
        let set = |seed: u64| {
            let mut texts: Vec<String> = pick(&lines, For::Post, "the build", seed)
                .into_iter()
                .map(|one| one.text)
                .collect();
            texts.sort();
            texts
        };
        assert_eq!(set(seed_of("story:1")), set(seed_of("story:1")));
        assert_ne!(set(seed_of("story:1")), set(seed_of("story:2")));
    }

    #[tokio::test]
    async fn a_line_keeps_its_move_once_written() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO voice_corpus (source, tone, text, features, added_at)
                     VALUES ('x_post', 'x_public', 'i am the ceo of a company with one employee',
                             '{}', '2026-12-01T00:00:00Z')",
                    [],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let pending = store.lines_without_moves(BATCH).await.unwrap();
        assert_eq!(pending.len(), 1);
        store
            .save_move(
                pending[0].0,
                "bravado".into(),
                "a big title for a tiny thing".into(),
            )
            .await
            .unwrap();
        assert_eq!(store.lines_without_moves(BATCH).await.unwrap().len(), 0);
        let moved = store.moved_lines().await.unwrap();
        assert_eq!(
            (moved[0].label.as_str(), moved[0].said.as_str()),
            ("bravado", "a big title for a tiny thing")
        );
    }

    #[test]
    fn a_version_that_lifts_six_words_of_his_is_rejected() {
        let moves = vec![Move {
            label: "deadpan".to_owned(),
            text: "took me three days to fix one missing comma".to_owned(),
            said: "he deflates the effort".to_owned(),
        }];
        assert!(
            lifted(
                "asterick (my local AI app) took me three days to fix one missing comma",
                &moves
            )
            .is_some()
        );
        assert_eq!(
            lifted(
                "took me three days to cut the prompt to 1,155 tokens",
                &moves
            ),
            None
        );
    }
}
