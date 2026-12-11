use std::fmt::Write as _;

use async_trait::async_trait;
use chrono::{TimeDelta, Utc};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::model::ToolSpec;
use crate::privacy::NeverMention;
use crate::store::{Project, Store};

const MAX_PROJECTS: usize = 8;
const MAX_COMMITS: usize = 15;
const MAX_CHARS: usize = 1_500;
const DEFAULT_DAYS: i64 = 7;
const MAX_DAYS: i64 = 30;

/// A project the never-mention list does not touch.
fn shown(project: &Project, never: &NeverMention) -> bool {
    never.find(&project.name).is_none() && never.find(&project.summary).is_none()
}

/// Lists the projects the user is building and what they are working on now.
pub struct ProjectsList {
    store: Store,
}

impl ProjectsList {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[async_trait]
impl Tool for ProjectsList {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "projects_list",
            description: "List the projects the user is building: name, one line, status, the \
                          Now building note and the day of the last commit.",
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    async fn call(&self, _arguments: Value) -> Result<ToolOutput, ToolError> {
        let never = self.store.never_mention().await?;
        let mut text = String::new();
        if let Some(note) = self
            .store
            .now_building()
            .await?
            .filter(|note| never.find(note).is_none())
        {
            writeln!(text, "Now building: {note}").ok();
        }
        let projects = self.store.projects().await?;
        for project in projects
            .iter()
            .filter(|project| shown(project, &never))
            .take(MAX_PROJECTS)
        {
            write!(
                text,
                "- {} ({}): {}",
                project.name, project.status, project.summary
            )
            .ok();
            if let Some(at) = project.last_commit_at.filter(|_| project.read_repo) {
                write!(text, " Last commit {}.", at.format("%d %b")).ok();
            }
            text.push('\n');
        }
        Ok(if text.is_empty() {
            "no projects yet".to_owned()
        } else {
            text
        }
        .into())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActivityArguments {
    project: String,
    days: Option<i64>,
}

/// Lists the commit subjects of one project, by day.
pub struct ProjectActivity {
    store: Store,
}

impl ProjectActivity {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[async_trait]
impl Tool for ProjectActivity {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "project_activity",
            description: "What the user shipped in one project lately: commit subjects by day \
                          with the folders touched and line counts. Days defaults to 7.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "project": { "type": "string" },
                    "days": { "type": "integer" }
                },
                "required": ["project"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let ActivityArguments { project, days } = serde_json::from_value(arguments)?;
        let never = self.store.never_mention().await?;
        let wanted = project.to_lowercase();
        let projects = self.store.projects().await?;
        let visible: Vec<&Project> = projects.iter().filter(|p| shown(p, &never)).collect();
        let Some(found) = visible
            .iter()
            .find(|p| p.name.to_lowercase() == wanted)
            .or_else(|| {
                visible
                    .iter()
                    .find(|p| p.name.to_lowercase().contains(&wanted))
            })
        else {
            let names: Vec<&str> = visible.iter().map(|p| p.name.as_str()).collect();
            return Ok(format!(
                "no project {project}; the projects are: {}",
                names.join(", ")
            )
            .into());
        };
        if !found.read_repo {
            return Ok(format!("reading {}'s repository is switched off", found.name).into());
        }
        let days = days.unwrap_or(DEFAULT_DAYS).clamp(1, MAX_DAYS);
        let commits = self
            .store
            .commits_since(found.id, Utc::now() - TimeDelta::days(days), MAX_COMMITS)
            .await?;
        let mut text = String::new();
        let mut day = None;
        for commit in commits
            .iter()
            .filter(|commit| never.find(&commit.subject).is_none())
        {
            let this_day = commit.committed_at.date_naive();
            if day != Some(this_day) {
                writeln!(text, "{}", this_day.format("%d %b")).ok();
                day = Some(this_day);
            }
            writeln!(
                text,
                "- {} [{}] +{} -{}",
                commit.subject,
                commit.areas.join(", "),
                commit.added,
                commit.removed
            )
            .ok();
        }
        if text.is_empty() {
            return Ok(format!("no commits in {} in the last {days} days", found.name).into());
        }
        Ok(text.chars().take(MAX_CHARS).collect::<String>().into())
    }
}
