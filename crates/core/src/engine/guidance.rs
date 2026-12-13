//! What the writer, the reviser and the editor read about him: his voice profile, his best posts
//! as examples (with the posts Asterick wrote that nobody saw, as what to avoid), how long his
//! posts run, and the style defaults his own posts set. All of it comes from his posts and is in
//! use as soon as it is measured.

use std::fmt::Write as _;

use super::checks::Style;
use super::corpus::{self, Candidate};
use super::moves::{self, For, Move};
use super::{his_voice, voice};
use crate::providers::guard;
use crate::store::{DraftContext, Exemplars, Store, StoreError, Voice};

/// What stands in for a voice profile before he has enough posts for one.
const PLAIN_VOICE: &str = "Short, plain and casual: one idea, said the way a developer types to a \
                           friend. No brand voice, no lecture.";

#[derive(Debug, Clone)]
pub struct Guidance {
    pub voice: Option<Voice>,
    /// The voice profile, or his numbers alone while no profile is built, or a plain default.
    how_he_writes: String,
    pub exemplars: Exemplars,
    pub style: Style,
    /// How long his posts of this kind usually are.
    pub length: String,
    /// The lines of his, from every source that is on, nearest to what is being answered.
    pub voice_lines: Vec<Candidate>,
    /// His own replies, word for word, that open a reply prompt. Empty for other kinds of draft.
    pub his_replies: Vec<String>,
    /// Lines of his with the move each makes, shown as how he makes a point.
    pub moves: Vec<Move>,
    /// How many of his originals start with a capital, of how many.
    pub capitals: (usize, usize),
}

impl Guidance {
    /// Guidance that knows nothing about him yet: for a new account, and for tests.
    #[must_use]
    pub fn plain() -> Self {
        Self {
            voice: None,
            how_he_writes: PLAIN_VOICE.to_owned(),
            exemplars: Exemplars::default(),
            style: Style::STRICT,
            length: String::new(),
            voice_lines: Vec::new(),
            his_replies: Vec::new(),
            moves: Vec::new(),
            capitals: (0, 0),
        }
    }

    /// The guidance for a draft of `kind` (`original`, `quote` or `reply`) about `topic`. A post
    /// in `exclude` is never an example.
    pub async fn load(
        store: &Store,
        kind: &str,
        topic: &str,
        exclude: &[String],
    ) -> Result<Self, StoreError> {
        let kinds: &[&str] = match kind {
            // A quote is a reaction to a post, like a reply: his replies are examples for it too.
            "quote" => &["quote", "reply"],
            "reply" => &["reply"],
            _ => &["original"],
        };
        let samples = store.own_samples().await?;
        let voice = store.live_voice().await?;
        let how_he_writes = match &voice {
            Some(voice) => voice.text.clone(),
            None => Some(voice::feature_table(&samples))
                .filter(|table| !table.is_empty())
                .unwrap_or_else(|| PLAIN_VOICE.to_owned()),
        };
        let originals: Vec<_> = samples
            .iter()
            .filter(|sample| sample.kind == "original")
            .collect();
        let capitals = (
            originals
                .iter()
                .filter(|sample| sample.features.capital)
                .count(),
            originals.len(),
        );
        let length_kind = if kind == "original" {
            "original"
        } else {
            "reply"
        };
        Ok(Self {
            voice,
            how_he_writes,
            exemplars: store.own_exemplars(kinds, topic, exclude).await?,
            style: store.style_for(kind).await?,
            length: voice::length_line(&samples, length_kind).unwrap_or_default(),
            voice_lines: Vec::new(),
            his_replies: Vec::new(),
            moves: Vec::new(),
            capitals,
        })
    }

    /// Adds the lines of his shown with their moves: six for a post, eight for a reply, two of
    /// them nearest to `about`, rotated by `seed` (a story or post id).
    pub async fn with_moves(
        mut self,
        store: &Store,
        kind: For,
        about: &str,
        seed: &str,
    ) -> Result<Self, StoreError> {
        let lines = store.moved_lines().await?;
        self.moves = moves::pick(&lines, kind, about, moves::seed_of(seed));
        Ok(self)
    }

    /// Adds his own replies, verbatim, for a reply prompt to open with: his X replies first, his
    /// most viewed and his shortest, and his messages only when fewer than [`his_voice::MIN_X_LINES`]
    /// of the X ones exist (they show word choice, never a template).
    pub async fn with_his_replies(mut self, store: &Store) -> Result<Self, StoreError> {
        let mut lines = his_voice::pick_lines(store.his_replies().await?, his_voice::SHOWN);
        if lines.len() < his_voice::MIN_X_LINES {
            let mut chat: Vec<String> = store
                .voice_candidates()
                .await?
                .into_iter()
                .filter(|line| line.tone != corpus::X_TONE)
                .map(|line| line.text)
                .collect();
            chat.sort_by_key(|text| text.chars().count());
            lines.extend(chat.into_iter().take(his_voice::MIN_X_LINES - lines.len()));
        }
        self.his_replies = lines;
        Ok(self)
    }

    /// Adds the four to six lines of his nearest to `about` (the post he is answering or the
    /// story being written), from his X posts first and then his messages. They are what he
    /// taught the writer, so they leave the machine only while learning may.
    pub async fn with_voice_lines(
        mut self,
        store: &Store,
        about: &str,
    ) -> Result<Self, StoreError> {
        let mut all = store.voice_candidates().await?;
        // With enough of his X lines, his messages are left out: they show word choice only.
        if all
            .iter()
            .filter(|line| line.tone == corpus::X_TONE)
            .count()
            >= his_voice::MIN_X_LINES
        {
            all.retain(|line| line.tone == corpus::X_TONE);
        }
        self.voice_lines = corpus::closest(&all, about).into_iter().cloned().collect();
        Ok(self)
    }

    /// Fills the placeholders of a prompt: his voice, his examples and his usual length.
    #[must_use]
    pub fn fill(&self, prompt: &str) -> String {
        prompt
            .replace("{{HIS_REPLIES}}", &self.his_block())
            .replace("{{HIS_MOVES}}", moves::render(&self.moves).trim_end())
            .replace("{{VOICE}}", self.how_he_writes.trim_end())
            .replace("{{EXEMPLARS}}", self.examples().trim_end())
            .replace("{{LENGTH}}", &self.length)
    }

    /// His replies word for word, then the card read from them.
    fn his_block(&self) -> String {
        if self.his_replies.is_empty() {
            return String::new();
        }
        let mut block =
            String::from("Write like these. They are his own replies, word for word:\n");
        for line in &self.his_replies {
            let _ = writeln!(block, "- {}", line.replace('\n', " / "));
        }
        block.push('\n');
        block.push_str(&his_voice::card(&self.his_replies));
        block
    }

    /// His best posts, then his nearest lines (marked as learned for the cloud guard).
    fn examples(&self) -> String {
        let lines: Vec<&Candidate> = self.voice_lines.iter().collect();
        let real = corpus::render(&lines);
        let mut block = self.exemplars.render();
        if !real.is_empty() {
            block.push('\n');
            block.push_str(&guard::learned(real.trim_end()));
        }
        block
    }

    /// What a draft written under this guidance was shown, for the record.
    #[must_use]
    pub fn context(&self, rule_ids: Vec<i64>, prompt: &str) -> DraftContext {
        DraftContext {
            rule_ids,
            exemplar_ids: self.exemplars.ids(),
            voice_id: self.voice.as_ref().map(|voice| voice.id),
            prompt_hash: voice::hash(prompt),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_writer_of_a_quote_reads_his_best_replies_with_what_they_answered() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        // Before a profile is built, his numbers stand in for it.
        let counted = Guidance::load(&store, "quote", "other", &[]).await.unwrap();
        assert!(
            counted
                .fill("{{VOICE}}")
                .starts_with("His replies (8 posts")
        );

        store
            .save_voice("He writes short.".into(), 8)
            .await
            .unwrap();
        let guidance = Guidance::load(&store, "quote", "other", &[]).await.unwrap();
        let prompt = crate::engine::write::writer_prompt(&guidance);
        // His top-quartile replies, each with the post it answered.
        assert!(prompt.contains("under @big: \"big post number 7\""));
        assert!(prompt.contains("his reaction: \"My reply number 7\""));
        assert!(prompt.contains("He writes short."));
        // A post held out is never its own example.
        let without = Guidance::load(&store, "quote", "other", &["r7".to_owned()])
            .await
            .unwrap();
        assert!(!without.exemplars.ids().contains(&"r7".to_owned()));
    }

    #[test]
    fn an_account_with_no_posts_gets_a_plain_voice_and_the_strict_style() {
        let plain = Guidance::plain();
        assert_eq!(plain.style, Style::STRICT);
        assert_eq!(plain.fill("x {{EXEMPLARS}} y"), "x  y");
        assert!(plain.fill("{{VOICE}}").starts_with("Short, plain"));
    }
}
