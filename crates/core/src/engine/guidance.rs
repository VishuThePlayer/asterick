//! What the writer, the reviser and the editor read about him: his voice profile, his best posts
//! as examples (with the posts Asterick wrote that nobody saw, as what to avoid), how long his
//! posts run, and the style defaults his own posts set. All of it comes from his posts and is in
//! use as soon as it is measured.

use super::checks::Style;
use super::corpus::{self, Candidate};
use super::voice;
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
        })
    }

    /// Adds the four to six lines of his nearest to `about` (the post he is answering or the
    /// story being written), from his X posts first and then his messages. They are what he
    /// taught the writer, so they leave the machine only while learning may.
    pub async fn with_voice_lines(
        mut self,
        store: &Store,
        about: &str,
    ) -> Result<Self, StoreError> {
        let all = store.voice_candidates().await?;
        self.voice_lines = corpus::closest(&all, about).into_iter().cloned().collect();
        Ok(self)
    }

    /// Fills the placeholders of a prompt: his voice, his examples and his usual length.
    #[must_use]
    pub fn fill(&self, prompt: &str) -> String {
        prompt
            .replace("{{VOICE}}", self.how_he_writes.trim_end())
            .replace("{{EXEMPLARS}}", self.examples().trim_end())
            .replace("{{LENGTH}}", &self.length)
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
