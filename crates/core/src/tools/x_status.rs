use std::fmt::Write as _;

use async_trait::async_trait;
use chrono::Utc;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::autopilot::safety::{ChannelMode, mode_of};
use crate::autopilot::{Channel, published_settings};
use crate::model::ToolSpec;
use crate::store::Store;

const RECENT: usize = 8;
const SCHEDULED: usize = 5;
const MAX_TEXT: usize = 100;

/// What the X autopilot panel shows: each channel's mode, pauses, what waits, what is scheduled
/// and what it did last. It reads only.
pub struct XStatus {
    store: Store,
}

impl XStatus {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

fn short(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default();
    if line.chars().count() <= MAX_TEXT {
        return line.to_owned();
    }
    let mut out: String = line.chars().take(MAX_TEXT).collect();
    out.push_str("...");
    out
}

fn mode_name(mode: ChannelMode) -> &'static str {
    match mode {
        ChannelMode::Off => "off",
        ChannelMode::Draft => "draft (waits for his Send)",
        ChannelMode::Auto => "auto",
    }
}

#[async_trait]
impl Tool for XStatus {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_status",
            description: "The X autopilot's state: each channel's mode and any pause, drafts \
                          waiting, posts scheduled on X and its latest actions.",
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    async fn call(&self, _arguments: Value) -> Result<ToolOutput, ToolError> {
        let settings = published_settings();
        let now = Utc::now();
        let mut text = String::new();
        if settings.dry_run {
            text.push_str("Dry run: nothing is pressed or opened on X.\n");
        }
        for channel in Channel::ALL {
            let state = self.store.autopilot_state(channel).await?;
            let mode = mode_of(&self.store, &settings, channel).await?;
            write!(text, "{}: {}", channel.as_str(), mode_name(mode)).ok();
            if let Some(why) = &state.paused {
                write!(text, ", paused ({})", short(why)).ok();
            }
            if let Some(why) = self.store.autopilot_fell_back(channel).await? {
                write!(text, ", dropped to draft ({})", short(&why)).ok();
            }
            if let Some(alert) = self.store.autopilot_no_judge(channel).await? {
                write!(
                    text,
                    ", no judge strong enough so {} left for him ({})",
                    alert.left,
                    short(&alert.why)
                )
                .ok();
            }
            let waiting = self.store.autopilot_waiting(channel, now).await?;
            writeln!(text, "; {waiting} waiting for his Send").ok();
        }
        let scheduled = self.store.autopilot_scheduled_list().await?;
        if !scheduled.is_empty() {
            writeln!(text, "Scheduled on X:").ok();
            for row in scheduled.iter().take(SCHEDULED) {
                let when = row.scheduled_for.map_or_else(
                    || "soon".to_owned(),
                    |at| at.format("%d %b %H:%M UTC").to_string(),
                );
                writeln!(text, "- {when}: {}", short(&row.text)).ok();
            }
        }
        let recent = self.store.autopilot_log(RECENT).await?;
        if !recent.is_empty() {
            writeln!(text, "Latest:").ok();
            for row in recent {
                write!(
                    text,
                    "- {} {} {} by {}",
                    row.acted_at.format("%d %b %H:%M UTC"),
                    row.channel,
                    row.status,
                    row.actor
                )
                .ok();
                if let Some(views) = row.views_24h.or(row.views_2h) {
                    write!(text, ", {views} views").ok();
                }
                writeln!(text, ": {}", short(&row.text)).ok();
            }
        }
        Ok(text.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn names_both_channels() {
        let store = Store::open_in_memory().unwrap();
        let text = XStatus::new(store).call(json!({})).await.unwrap().text;
        assert!(text.contains("posts: "), "{text}");
        assert!(text.contains("replies: "), "{text}");
    }
}
