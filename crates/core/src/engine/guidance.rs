//! What the writer, the reviser and the reviewer read about him: either the prompts as they were
//! before his own posts were studied (the baseline), or the studied ones with his voice profile,
//! his best posts as examples and a reviewer calibrated on them. Which one is live is decided by
//! the offline test; the same type carries the candidate into that test.

use std::fmt::Write as _;

use super::checks::Style;
use super::voice;
use crate::store::{Calibration, DraftContext, Exemplars, Store, StoreError, Voice};

/// Which guidance to load.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Which {
    /// The studied one when its profile has won the test, the baseline otherwise.
    Live,
    /// The prompts as they were, whatever has been built since.
    Baseline,
    /// The newest profile and house rules, which have not won the test yet.
    Candidate,
}

#[derive(Debug, Clone)]
pub struct Guidance {
    /// Whether the studied prompts are used; the baseline prompts otherwise.
    pub studied: bool,
    pub voice: Option<Voice>,
    pub exemplars: Exemplars,
    /// The reviewer's calibration block.
    pub calibration: String,
    pub style: Style,
    /// How long his posts of this kind usually are.
    pub length: String,
}

impl Guidance {
    #[must_use]
    pub fn baseline() -> Self {
        Self {
            studied: false,
            voice: None,
            exemplars: Exemplars::default(),
            calibration: String::new(),
            style: Style::LEGACY,
            length: String::new(),
        }
    }

    /// The guidance for a draft of `kind` (`original`, `quote` or `reply`) about `topic`. A post
    /// in `exclude` is never an example: the test's own gold.
    pub async fn load(
        store: &Store,
        which: Which,
        kind: &str,
        topic: &str,
        exclude: &[String],
    ) -> Result<Self, StoreError> {
        let voice = match which {
            Which::Baseline => None,
            Which::Live => store.live_voice().await?,
            Which::Candidate => store.candidate_voice().await?,
        };
        let Some(voice) = voice else {
            return Ok(Self::baseline());
        };
        let kinds: &[&str] = match kind {
            // A quote is a reaction to a post, like a reply: his replies are examples for it too.
            "quote" => &["quote", "reply"],
            "reply" => &["reply"],
            _ => &["original"],
        };
        Ok(Self {
            studied: true,
            exemplars: store.own_exemplars(kinds, topic, exclude).await?,
            calibration: render_calibration(&store.calibration(exclude).await?),
            style: store.style_for(kind, which == Which::Candidate).await?,
            length: voice::length_line(
                &store.own_samples().await?,
                if kind == "original" {
                    "original"
                } else {
                    "reply"
                },
            )
            .unwrap_or_default(),
            voice: Some(voice),
        })
    }

    /// Fills the placeholders a studied prompt has. The baseline prompts have none.
    #[must_use]
    pub fn fill(&self, prompt: &str) -> String {
        let voice = self.voice.as_ref().map_or("", |voice| voice.text.as_str());
        prompt
            .replace("{{VOICE}}", voice)
            .replace("{{EXEMPLARS}}", self.exemplars.render().trim_end())
            .replace("{{LENGTH}}", &self.length)
            .replace("{{CALIBRATION}}", self.calibration.trim_end())
    }

    /// What a draft written under this guidance was shown, for the record.
    #[must_use]
    pub fn context(&self, rule_ids: Vec<i64>, prompt: &str) -> DraftContext {
        DraftContext {
            rule_ids,
            exemplar_ids: self.exemplars.ids(),
            voice_id: self.voice.as_ref().map(|voice| voice.id),
            holdout: false,
            prompt_hash: voice::hash(prompt),
        }
    }
}

fn render_calibration(calibration: &Calibration) -> String {
    let mut block = String::new();
    let line = |text: &str, views: Option<i64>| {
        let views = views.map_or(String::new(), |views| format!(" ({views} views)"));
        format!("\"{}\"{views}", text.replace('\n', " / "))
    };
    if !calibration.top.is_empty() {
        block.push_str("- Top performers of his own (would score 8-10): ");
        let items: Vec<String> = calibration
            .top
            .iter()
            .map(|(text, views)| line(text, *views))
            .collect();
        let _ = writeln!(block, "{}.", items.join("; "));
    }
    if !calibration.bottom.is_empty() {
        block.push_str("- His weakest posts, and drafts he rejected as boring (would score 2-4): ");
        let items: Vec<String> = calibration
            .bottom
            .iter()
            .map(|(text, views)| line(text, *views))
            .collect();
        let _ = writeln!(block, "{}.", items.join("; "));
    }
    block
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_calibration_names_his_best_and_his_worst() {
        let block = render_calibration(&Calibration {
            top: vec![("Google dropped a banger".into(), Some(2788))],
            bottom: vec![("Real".into(), Some(4)), ("generic draft".into(), None)],
        });
        assert!(block.contains("(would score 8-10): \"Google dropped a banger\" (2788 views)"));
        assert!(block.contains("\"generic draft\"."));
    }

    #[tokio::test]
    async fn the_writer_of_a_quote_reads_his_best_replies_with_what_they_answered() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        store
            .save_voice_candidate("He writes short.".into(), 8)
            .await
            .unwrap();
        store.promote_candidates(1).await.unwrap();
        let guidance = Guidance::load(&store, Which::Live, "quote", "other", &[])
            .await
            .unwrap();
        assert!(guidance.studied);
        let prompt = crate::engine::write::writer_prompt(&guidance);
        // His top-quartile replies, each with the post it answered.
        assert!(prompt.contains("under @big: \"big post number 7\""));
        assert!(prompt.contains("his reaction: \"My reply number 7\""));
        assert!(prompt.contains("He writes short."));
        // None of the five posts that used to be written into the prompt.
        for old in [
            "Avg ai generated comment",
            "Would love to apply as full stack developer",
            "Real posts of his, for voice only",
        ] {
            assert!(!prompt.contains(old), "{old}");
        }
        // Until the profile has won its test, the baseline prompts are what is live.
        let waiting = Store::open_in_memory().unwrap();
        waiting.save_voice_candidate("x".into(), 1).await.unwrap();
        let live = Guidance::load(&waiting, Which::Live, "quote", "other", &[])
            .await
            .unwrap();
        assert!(!live.studied);
        assert!(
            crate::engine::write::writer_prompt(&live)
                .contains("Real posts of his, for voice only")
        );
    }

    #[test]
    fn the_baseline_has_no_voice_and_the_old_style() {
        let baseline = Guidance::baseline();
        assert!(!baseline.studied);
        assert_eq!(baseline.style, Style::LEGACY);
        assert_eq!(baseline.fill("x {{VOICE}} y"), "x  y");
    }
}
