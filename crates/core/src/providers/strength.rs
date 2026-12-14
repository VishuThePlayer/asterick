//! How strong a model is as a judge, and the one rule that uses it: a judge is never weaker than
//! the model whose text it judges, and a light model never judges at all.
//!
//! The order is coarse on purpose. Only what is known is ranked: Opus over Sonnet over every other
//! full-size model, and the light ones (Flash-Lite, the local model, Haiku in old ledger rows)
//! last. With Sonnet writing, the judge is Opus: the router never lets a writer read its own text.

/// A light model: it may write a fallback, but it never judges.
pub const LIGHT: u8 = 1;
/// The lowest strength that may judge.
pub const FULL: u8 = 2;
const SONNET: u8 = 3;
const OPUS: u8 = 4;

/// The strength of a model, named as a route step (`relay:claude:opus`) or as the ledger names
/// what answered (`provider:model`). An unknown model is full-size: only the ledger knows what
/// really answered, and a name nobody ranked is not proof of weakness.
#[must_use]
pub fn strength(model: &str) -> u8 {
    let name = model.to_ascii_lowercase();
    if name.contains("haiku") || name.contains("lite") || name.starts_with("glm") {
        LIGHT
    } else if name.contains("opus") {
        OPUS
    } else if name.contains("sonnet") {
        SONNET
    } else {
        FULL
    }
}

/// Whether `judge` may judge what `writer` wrote: it can judge at all, and it is at least as
/// strong as the writer. An unknown writer asks only for a judge that can judge.
#[must_use]
pub fn may_judge(writer: Option<&str>, judge: &str) -> bool {
    let judge = strength(judge);
    judge >= FULL && judge >= writer.map_or(0, strength)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPUS_STEP: &str = "relay:claude:opus";
    const SONNET_STEP: &str = "relay:claude:sonnet";
    const FLASH: &str = "gemini:gemini-3.5-flash";

    #[test]
    fn opus_is_over_sonnet_over_the_rest_and_the_light_ones_are_last() {
        assert!(strength(OPUS_STEP) > strength(SONNET_STEP));
        assert!(strength(SONNET_STEP) > strength(FLASH));
        for full in [
            FLASH,
            "comma:gemini-web:Neon",
            "groq:openai/gpt-oss-120b",
            "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
            "someone:new-model",
        ] {
            assert_eq!(strength(full), FULL, "{full}");
        }
        for light in [
            "gemini:gemini-3.1-flash-lite",
            "gemini:gemini-3.5-flash-lite",
            "glm",
            "glm:glm-5.2",
            "relay:claude:haiku",
        ] {
            assert_eq!(strength(light), LIGHT, "{light}");
        }
    }

    #[test]
    fn ai_studio_ids_rank_as_the_api_s_do() {
        for full in [
            "comma:aistudio:gemini-4-neon",
            "comma:aistudio:gemini-4-hydrogen",
            "comma:aistudio:gemini-pro-latest",
            "comma:aistudio:gemini-3.8-flash",
        ] {
            assert_eq!(strength(full), FULL, "{full}");
        }
        assert_eq!(strength("comma:aistudio:gemini-3.5-flash-lite"), LIGHT);
        assert_eq!(
            strength("comma:aistudio:gemini-3.5-flash-lite"),
            strength("gemini:gemini-3.5-flash-lite"),
            "one model on two lanes"
        );
        assert!(may_judge(Some("comma:aistudio:gemini-4-neon"), "comma:aistudio:gemini-pro-latest"));
        assert!(!may_judge(None, "comma:aistudio:gemini-3.5-flash-lite"));
        assert!(!may_judge(Some(SONNET_STEP), "comma:aistudio:gemini-4-neon"));
    }

    #[test]
    fn with_sonnet_writing_only_opus_may_judge() {
        assert!(may_judge(Some(SONNET_STEP), OPUS_STEP));
        for weaker in [
            FLASH,
            "comma:gemini-web:Neon",
            "groq:openai/gpt-oss-120b",
            "gemini:gemini-3.1-flash-lite",
            "relay:claude:haiku",
            "glm",
        ] {
            assert!(!may_judge(Some(SONNET_STEP), weaker), "{weaker}");
        }
        // The same strength is strong enough; the router keeps a writer from its own text.
        assert!(may_judge(Some(SONNET_STEP), SONNET_STEP));
        assert!(may_judge(Some(OPUS_STEP), OPUS_STEP));
        assert!(!may_judge(Some(OPUS_STEP), SONNET_STEP));
    }

    #[test]
    fn a_full_size_writer_takes_any_full_size_judge_and_a_light_one_never_judges() {
        assert!(may_judge(Some(FLASH), SONNET_STEP));
        assert!(may_judge(Some(FLASH), OPUS_STEP));
        assert!(may_judge(Some("comma:gemini-web:Neon"), FLASH));
        assert!(may_judge(None, FLASH));
        for light in ["gemini:gemini-3.1-flash-lite", "relay:claude:haiku", "glm"] {
            assert!(!may_judge(Some("glm"), light), "{light}");
            assert!(!may_judge(None, light), "{light}");
        }
    }
}
