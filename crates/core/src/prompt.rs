//! The system prompt of an agent: its base text plus the index of skills it may read.

use std::sync::Arc;

use crate::skills::SkillLibrary;

pub struct Prompt {
    base: String,
    skills: Arc<SkillLibrary>,
    /// The ability whose skills are listed beside the core ones; `None` lists every skill.
    ability: Option<&'static str>,
}

impl Prompt {
    #[must_use]
    pub fn new(base: String, skills: Arc<SkillLibrary>, ability: Option<&'static str>) -> Self {
        Self {
            base,
            skills,
            ability,
        }
    }

    /// The prompt for one run. Skills are scanned again first, so a file edited by hand shows
    /// in the index of the next run. The index follows the base text, so the model server's
    /// cached prefix changes only when a skill does.
    #[must_use]
    pub fn render(&self) -> String {
        self.skills.refresh();
        let index = self.skills.index(self.ability);
        if index.is_empty() {
            self.base.clone()
        } else {
            [self.base.as_str(), "\n\n", &index].concat()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_skills_the_prompt_is_the_base_text() {
        let prompt = Prompt::new("base".into(), Arc::new(SkillLibrary::empty()), None);
        assert_eq!(prompt.render(), "base");
    }
}
