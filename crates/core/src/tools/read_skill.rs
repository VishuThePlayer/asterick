use std::sync::Arc;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::model::ToolSpec;
use crate::skills::{INDEX_NAME, READ_SKILL, SkillLibrary};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    name: String,
    file: Option<String>,
}

/// Reads a skill's playbook, or one of its reference files.
pub struct ReadSkill {
    skills: Arc<SkillLibrary>,
    /// The ability this agent belongs to; it reads that ability's skills and the core ones.
    ability: Option<&'static str>,
}

impl ReadSkill {
    #[must_use]
    pub fn new(skills: Arc<SkillLibrary>, ability: Option<&'static str>) -> Self {
        Self { skills, ability }
    }
}

#[async_trait]
impl Tool for ReadSkill {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: READ_SKILL,
            description: "Read a skill from the list in the system prompt before doing the task \
                          it covers. Optional file reads one of its reference files.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "file": { "type": "string" }
                },
                "required": ["name"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { name, file } = serde_json::from_value(arguments)?;
        self.skills.refresh();
        if name == INDEX_NAME {
            return Ok(self.skills.full_index(self.ability).into());
        }
        let allowed = self
            .skills
            .visible(self.ability)
            .iter()
            .any(|skill| skill.name == name);
        let read = allowed
            .then(|| self.skills.read(&name, file.as_deref()))
            .and_then(Result::ok);
        Ok(read
            .unwrap_or_else(|| {
                format!(
                    "no skill {name}{}; the skills are:\n{}",
                    file.map(|file| format!(" with file {file}"))
                        .unwrap_or_default(),
                    self.skills.full_index(self.ability)
                )
            })
            .into())
    }
}
