//! The micro-reflection's side of the store: which decision is next, what it was about, and
//! what the verdict changes. Every change and every refusal is a row in the ledger.

use chrono::{TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};

use super::ledger::{self, Entry};
use super::{FeedKind, Pool, Store, StoreError};
use crate::engine::voice;
use crate::model::Lane;
use crate::store::NewTask;

/// A burst of decisions is one task: the first one waits this long for the rest.
pub const DEBOUNCE: TimeDelta = TimeDelta::seconds(60);
pub const REFLECT_KIND: &str = "learning.reflect";

/// What a decision was about, for scoping the rule it teaches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    /// `original`, `quote` or `reply`.
    pub kind: String,
    pub format: Option<String>,
    pub topic: String,
}

/// A decision nobody has reflected on yet.
#[derive(Debug, Clone)]
pub struct Pending {
    pub id: i64,
    pub kind: String,
    pub original_text: String,
    pub final_text: Option<String>,
    pub reason: Option<String>,
    pub context: Context,
}

/// Where a rule applies: only to drafts of this kind, format and topic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scope {
    pub kind: Option<String>,
    pub format: Option<String>,
    pub topic: Option<String>,
}

/// What the gates let through from one reflection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Add {
        text: String,
        about: String,
        scope: Scope,
    },
    Update {
        rule: i64,
        text: String,
    },
    Support {
        rule: i64,
    },
    Contradict {
        rule: i64,
    },
    Noop(String),
    /// A gate said no: which, and what it refused.
    Refused {
        gate: &'static str,
        text: String,
    },
}

/// What a verdict did, for the log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Applied {
    pub op: &'static str,
    pub rule: Option<i64>,
}

impl Store {
    /// Queues the reflection that reads new decisions. Decisions that arrive while it waits or
    /// runs are read by it too, so a burst of triage is one task.
    pub async fn queue_reflection(&self) -> Result<(), StoreError> {
        let task = NewTask::new(
            REFLECT_KIND,
            "Learning from your latest decision",
            Lane::Background,
            Pool::Background,
        )
        .deduped_on(REFLECT_KIND)
        .delayed(DEBOUNCE);
        self.enqueue(task).await?;
        Ok(())
    }

    /// How many decisions are waiting to be reflected on.
    pub async fn unreflected(&self) -> Result<usize, StoreError> {
        self.call(|conn| {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM draft_events
                 WHERE reflected_at IS NULL AND kind IN ('edited', 'rejected', 'reply_edited',
                                                         'wrote_own', 'cancelled')",
                [],
                |row| row.get(0),
            )?;
            Ok(usize::try_from(count).unwrap_or_default())
        })
        .await
    }

    /// The oldest decision that has not been reflected on.
    pub async fn next_to_reflect(&self) -> Result<Option<Pending>, StoreError> {
        self.call(|conn| {
            let Some((id, kind, original, final_text, reason, draft, suggestion)) = conn
                .query_row(
                    "SELECT id, kind, original_text, final_text, reason, draft_id, suggestion_id
                     FROM draft_events
                     WHERE reflected_at IS NULL AND kind IN ('edited', 'rejected', 'reply_edited',
                                                             'wrote_own', 'cancelled')
                     ORDER BY id LIMIT 1",
                    [],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, Option<String>>(3)?,
                            row.get::<_, Option<String>>(4)?,
                            row.get::<_, Option<i64>>(5)?,
                            row.get::<_, Option<i64>>(6)?,
                        ))
                    },
                )
                .optional()?
            else {
                return Ok(None);
            };
            let context = context_of(conn, draft, suggestion, &original)?;
            Ok(Some(Pending {
                id,
                kind,
                original_text: original,
                final_text,
                reason,
                context,
            }))
        })
        .await
    }

    /// Applies what the gates let through and marks the decision reflected on. `model` is the
    /// model the reflection ran on, recorded in the ledger.
    pub async fn finish_reflection(
        &self,
        event: i64,
        model: String,
        verdict: Verdict,
    ) -> Result<Applied, StoreError> {
        let (applied, announce) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let (applied, announce) = apply(&tx, event, &model, verdict)?;
                tx.execute(
                    "UPDATE draft_events SET reflected_at = ?2 WHERE id = ?1",
                    params![event, Utc::now()],
                )?;
                tx.commit()?;
                Ok((applied, announce))
            })
            .await?;
        if let Some(rule) = announce {
            self.add_feed(FeedKind::Learned, rule.to_string()).await?;
        }
        Ok(applied)
    }

    /// Marks a decision reflected on without a verdict, when the model could not be asked.
    pub async fn skip_reflection(&self, event: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE draft_events SET reflected_at = ?2 WHERE id = ?1",
                params![event, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }
}

fn context_of(
    conn: &Connection,
    draft: Option<i64>,
    suggestion: Option<i64>,
    text: &str,
) -> rusqlite::Result<Context> {
    if let Some(draft) = draft {
        let (format, title, quoted): (Option<String>, Option<String>, bool) = conn.query_row(
            "SELECT d.hook_type, s.title,
                    EXISTS (SELECT 1 FROM news_items n WHERE n.story_id = d.story_id
                            AND n.url LIKE '%/status/%')
             FROM drafts d LEFT JOIN stories s ON s.id = d.story_id WHERE d.id = ?1",
            [draft],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let topic = voice::topic_of(&[text, title.as_deref().unwrap_or_default()].join(" "));
        return Ok(Context {
            kind: if quoted { "quote" } else { "original" }.to_owned(),
            format,
            topic: topic.to_owned(),
        });
    }
    let format: Option<String> = match suggestion {
        Some(id) => conn
            .query_row(
                "SELECT kind FROM reply_suggestions WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?,
        None => None,
    };
    Ok(Context {
        kind: "reply".to_owned(),
        format,
        topic: voice::topic_of(text).to_owned(),
    })
}

/// The reflection a verdict belongs to, writing to its transaction.
struct Reflecting<'a, 'conn> {
    tx: &'a rusqlite::Transaction<'conn>,
    event: i64,
    model: &'a str,
}

/// The ledger's reason when a reflection tries to change a rule he wrote himself.
const OUTRANKED: &str = "precedence: a rule he wrote himself outranks a reflection";

impl Reflecting<'_, '_> {
    /// One line in the ledger, with the decision as its cause.
    fn note(
        &self,
        op: &str,
        rule: Option<i64>,
        change: (Option<&str>, Option<&str>),
        refused: Option<&str>,
    ) -> rusqlite::Result<()> {
        let mut entry = Entry::new("reflect", op);
        entry.model = Some(self.model);
        entry.rule_id = rule;
        (entry.before, entry.after) = change;
        entry.refused = refused;
        entry.cause = Some(serde_json::json!([self.event]).to_string());
        ledger::record(self.tx, &entry)
    }

    /// The decision becomes evidence for the rule.
    fn cite(&self, rule: i64) -> rusqlite::Result<()> {
        self.tx.execute(
            "INSERT OR IGNORE INTO rule_evidence (rule_id, event_id) VALUES (?1, ?2)",
            params![rule, self.event],
        )?;
        Ok(())
    }

    /// Whether the rule is one he wrote himself, which a reflection may support but not change.
    fn is_his(&self, rule: i64) -> rusqlite::Result<bool> {
        let origin: String =
            self.tx
                .query_row("SELECT origin FROM rules WHERE id = ?1", [rule], |row| {
                    row.get(0)
                })?;
        Ok(origin == "user")
    }

    fn add(&self, text: &str, about: &str, scope: &Scope) -> rusqlite::Result<i64> {
        let now = Utc::now();
        self.tx.execute(
            "INSERT INTO rules (file, text, status, origin, about, scope_kind, scope_format,
                                scope_topic, updated_at, last_supported_at)
             VALUES ('style', ?1, 'candidate', 'edit', ?2, ?3, ?4, ?5, ?6, ?6)",
            params![text, about, scope.kind, scope.format, scope.topic, now],
        )?;
        let id = self.tx.last_insert_rowid();
        self.cite(id)?;
        self.note("add", Some(id), (None, Some(text)), None)?;
        Ok(id)
    }

    fn update(&self, rule: i64, text: &str) -> rusqlite::Result<&'static str> {
        if self.is_his(rule)? {
            self.note("update", Some(rule), (None, Some(text)), Some(OUTRANKED))?;
            return Ok("refused");
        }
        let before: String =
            self.tx
                .query_row("SELECT text FROM rules WHERE id = ?1", [rule], |row| {
                    row.get(0)
                })?;
        self.tx.execute(
            "UPDATE rules SET text = ?2, updated_at = ?3, last_supported_at = ?3 WHERE id = ?1",
            params![rule, text, Utc::now()],
        )?;
        self.cite(rule)?;
        self.note("update", Some(rule), (Some(&before), Some(text)), None)?;
        Ok("update")
    }

    fn support(&self, rule: i64) -> rusqlite::Result<()> {
        self.cite(rule)?;
        self.tx.execute(
            "UPDATE rules SET last_supported_at = ?2, updated_at = ?2 WHERE id = ?1",
            params![rule, Utc::now()],
        )?;
        self.note("support", Some(rule), (None, None), None)
    }

    fn contradict(&self, rule: i64) -> rusqlite::Result<&'static str> {
        if self.is_his(rule)? {
            self.note("contradict", Some(rule), (None, None), Some(OUTRANKED))?;
            return Ok("refused");
        }
        self.tx.execute(
            "UPDATE rules SET harmful = harmful + 1 WHERE id = ?1",
            [rule],
        )?;
        self.note("contradict", Some(rule), (None, None), None)?;
        Ok("contradict")
    }
}

/// Writes one verdict. Returns what it did and the rule to announce, if it made one.
fn apply(
    tx: &rusqlite::Transaction<'_>,
    event: i64,
    model: &str,
    verdict: Verdict,
) -> rusqlite::Result<(Applied, Option<i64>)> {
    let reflecting = Reflecting { tx, event, model };
    let done = |op, rule| (Applied { op, rule }, None);
    Ok(match verdict {
        Verdict::Add { text, about, scope } => {
            let id = reflecting.add(&text, &about, &scope)?;
            (
                Applied {
                    op: "add",
                    rule: Some(id),
                },
                Some(id),
            )
        }
        Verdict::Update { rule, text } => done(reflecting.update(rule, &text)?, Some(rule)),
        Verdict::Support { rule } => {
            reflecting.support(rule)?;
            done("support", Some(rule))
        }
        Verdict::Contradict { rule } => done(reflecting.contradict(rule)?, Some(rule)),
        Verdict::Noop(_) => done("noop", None),
        Verdict::Refused { gate, text } => {
            reflecting.note("add", None, (None, Some(&text)), Some(gate))?;
            done("refused", None)
        }
    })
}

/// What a draft was shown, so a rule's `helpful` count and a rule-free holdout can be worked out.
#[derive(Debug, Clone, Default)]
pub struct DraftContext {
    pub rule_ids: Vec<i64>,
    pub exemplar_ids: Vec<String>,
    pub voice_id: Option<i64>,
    pub holdout: bool,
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
                     (draft_id, rule_ids, exemplar_ids, voice_id, holdout, prompt_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    draft.0,
                    serde_json::json!(context.rule_ids).to_string(),
                    serde_json::json!(context.exemplar_ids).to_string(),
                    context.voice_id,
                    context.holdout,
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

#[cfg(test)]
mod tests {
    use super::*;

    async fn rejected(store: &Store, reason: Option<&str>) -> i64 {
        let draft = store
            .create_draft("reaction draft".into(), Some("reaction".into()))
            .await
            .unwrap();
        store
            .reject_draft(draft, reason.map(str::to_owned))
            .await
            .unwrap();
        store.next_to_reflect().await.unwrap().unwrap().id
    }

    #[tokio::test]
    async fn a_rejection_is_waiting_with_its_context_and_a_task_is_queued() {
        let store = Store::open_in_memory().unwrap();
        let id = rejected(&store, Some("not my voice")).await;
        let pending = store.next_to_reflect().await.unwrap().unwrap();
        assert_eq!(pending.id, id);
        assert_eq!(pending.context.format.as_deref(), Some("reaction"));
        assert_eq!(pending.context.kind, "original");
        assert_eq!(store.unreflected().await.unwrap(), 1);
        let tasks = store
            .tasks(crate::store::TaskFilter {
                kind: Some(REFLECT_KIND.to_owned()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(tasks.len(), 1);
        // The first task waits for the rest of a burst.
        assert!(tasks[0].run_after > Utc::now() + TimeDelta::seconds(30));
    }

    #[tokio::test]
    async fn a_scoped_candidate_is_live_at_once_for_its_kind_and_for_nothing_else() {
        let store = Store::open_in_memory().unwrap();
        let id = rejected(&store, Some("not my voice")).await;
        let verdict = Verdict::Add {
            text: "starts with a capital".into(),
            about: "opener".into(),
            scope: Scope {
                kind: Some("original".into()),
                format: Some("reaction".into()),
                topic: None,
            },
        };
        let applied = store
            .finish_reflection(id, "glm".into(), verdict)
            .await
            .unwrap();
        assert_eq!(applied.op, "add");
        assert!(store.next_to_reflect().await.unwrap().is_none());

        let seen = store.learned_prompt("original", "other").await.unwrap();
        assert!(
            seen.text
                .contains("for reaction drafts: starts with a capital")
        );
        assert_eq!(seen.rule_ids, vec![applied.rule.unwrap()]);
        let other = store.learned_prompt("reply", "other").await.unwrap();
        assert!(!other.text.contains("starts with a capital"));
        // Nothing has promoted it: it is a candidate, and its evidence is the decision.
        let rules = store.rules().await.unwrap();
        assert_eq!(rules[0].status, "candidate");
        assert_eq!(rules[0].evidence, 1);
    }

    #[tokio::test]
    async fn a_refusal_and_a_rule_he_wrote_himself_are_kept_in_the_ledger() {
        let store = Store::open_in_memory().unwrap();
        let mine = store
            .add_user_rule("style".into(), "always lowercase".into())
            .await
            .unwrap();
        let id = rejected(&store, None).await;
        store
            .finish_reflection(
                id,
                "glm".into(),
                Verdict::Update {
                    rule: mine,
                    text: "always capitalise".into(),
                },
            )
            .await
            .unwrap();
        let second = rejected(&store, None).await;
        store
            .finish_reflection(
                second,
                "glm".into(),
                Verdict::Refused {
                    gate: "fixed rule",
                    text: "tag people".into(),
                },
            )
            .await
            .unwrap();
        let ledger = store.ledger(10).await.unwrap();
        let refused: Vec<_> = ledger
            .iter()
            .filter(|row| row.outcome == "refused")
            .collect();
        assert_eq!(refused.len(), 2);
        assert!(
            refused
                .iter()
                .any(|row| row.reason.as_deref() == Some("fixed rule"))
        );
        let rules = store.rules().await.unwrap();
        assert_eq!(rules[0].text, "always lowercase");
    }
}
