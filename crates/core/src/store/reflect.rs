//! What a draft was shown: its rules, examples and voice, kept so an unedited approval can credit
//! the rules that were in its prompt. (The micro-reflection that once read decisions is gone.)

use chrono::Utc;
use rusqlite::{Connection, params};

use super::{Store, StoreError};

/// What a draft was shown, so a rule's `helpful` count can be worked out.
#[derive(Debug, Clone, Default)]
pub struct DraftContext {
    pub rule_ids: Vec<i64>,
    pub exemplar_ids: Vec<String>,
    pub voice_id: Option<i64>,
    pub prompt_hash: String,
}

impl Store {
    pub async fn record_draft_context(
        &self,
        draft: super::DraftId,
        context: DraftContext,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT OR REPLACE INTO draft_context
                     (draft_id, rule_ids, exemplar_ids, voice_id, prompt_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    draft.0,
                    serde_json::json!(context.rule_ids).to_string(),
                    serde_json::json!(context.exemplar_ids).to_string(),
                    context.voice_id,
                    context.prompt_hash,
                ],
            )?;
            Ok(())
        })
        .await
    }
}

/// An unedited approval is a vote for every rule the draft was shown.
pub(super) fn credit_rules(conn: &Connection, draft: super::DraftId) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE rules SET helpful = helpful + 1, last_supported_at = ?2
         WHERE id IN (SELECT value FROM draft_context, json_each(draft_context.rule_ids)
                      WHERE draft_id = ?1)",
        params![draft.0, Utc::now()],
    )?;
    Ok(())
}
