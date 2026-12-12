//! One stored post as the card draws it: its author, text, pictures, quoted post and the counts of
//! its newest snapshot. Every list that shows a post on X builds it here.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{OwnHandle, Store, StoreError};

#[derive(Debug, Clone, Serialize)]
pub struct XAuthor {
    pub handle: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    /// `None` when the page did not say.
    pub verified: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct XMedia {
    /// `image`, `video` or `gif`.
    pub kind: &'static str,
    /// The picture, or a video's first frame.
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct XQuoted {
    pub id: Option<String>,
    pub handle: Option<String>,
    pub text: Option<String>,
    pub media: Vec<XMedia>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Counts {
    pub replies: Option<i64>,
    pub reposts: Option<i64>,
    pub likes: Option<i64>,
    pub views: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct XPost {
    #[serde(flatten)]
    pub author: XAuthor,
    pub id: String,
    pub posted_at: Option<DateTime<Utc>>,
    pub text: String,
    pub media: Vec<XMedia>,
    pub quoted: Option<XQuoted>,
    pub counts: Counts,
    /// When the counts were read.
    pub captured_at: Option<DateTime<Utc>>,
}

fn media(images: &str, kind: &'static str) -> Vec<XMedia> {
    super::xlab::urls(images)
        .into_iter()
        .map(|url| XMedia { kind, url })
        .collect()
}

/// The card of one stored post, or `None` when it is not stored.
pub(super) fn card(conn: &Connection, id: &str) -> rusqlite::Result<Option<XPost>> {
    conn.prepare_cached(
        "SELECT p.id, p.handle, p.author_name, p.avatar_url, p.verified, p.created_at, p.text,
                p.media_type, p.images, p.quoted_id, p.quoted_handle, p.quoted_text,
                p.quoted_images, s.replies, s.reposts, s.likes, s.views, s.captured_at
         FROM posts p
         LEFT JOIN metric_snapshots s ON s.rowid = (SELECT rowid FROM metric_snapshots
                                                    WHERE post_id = p.id
                                                    ORDER BY captured_at DESC LIMIT 1)
         WHERE p.id = ?1",
    )?
    .query_row([id], |row| {
        let kind = match row.get::<_, Option<String>>(7)?.as_deref() {
            Some("video") => "video",
            Some("gif") => "gif",
            _ => "image",
        };
        let quoted_id: Option<String> = row.get(9)?;
        let quoted_text: Option<String> = row.get(11)?;
        let quoted = quoted_id.is_some().then(|| -> rusqlite::Result<XQuoted> {
            Ok(XQuoted {
                id: quoted_id.clone(),
                handle: row.get(10)?,
                text: quoted_text.filter(|text| !text.trim().is_empty()),
                media: media(&row.get::<_, String>(12)?, "image"),
            })
        });
        Ok(XPost {
            author: XAuthor {
                handle: row.get(1)?,
                name: row
                    .get::<_, Option<String>>(2)?
                    .filter(|name| !name.is_empty()),
                avatar_url: row.get(3)?,
                verified: row.get(4)?,
            },
            id: row.get(0)?,
            posted_at: row.get(5)?,
            text: row.get(6)?,
            media: media(&row.get::<_, String>(8)?, kind),
            quoted: quoted.transpose()?,
            counts: Counts {
                replies: row.get(13)?,
                reposts: row.get(14)?,
                likes: row.get(15)?,
                views: row.get(16)?,
            },
            captured_at: row.get(17)?,
        })
    })
    .optional()
}

impl Store {
    /// The cards of these posts, by id; posts that are not stored are left out.
    pub async fn x_cards(&self, ids: Vec<String>) -> Result<HashMap<String, XPost>, StoreError> {
        self.call(move |conn| {
            let mut cards = HashMap::new();
            for id in ids {
                if cards.contains_key(&id) {
                    continue;
                }
                if let Some(found) = card(conn, &id)? {
                    cards.insert(id, found);
                }
            }
            Ok(cards)
        })
        .await
    }

    /// How he appears on X, from the newest of his stored posts that says.
    pub async fn x_me(&self, own: OwnHandle) -> Result<XAuthor, StoreError> {
        self.call(move |conn| {
            let newest = |column: &str| -> rusqlite::Result<Option<rusqlite::types::Value>> {
                conn.query_row(
                    &format!(
                        "SELECT {column} FROM posts
                         WHERE handle = ?1 COLLATE NOCASE AND {column} IS NOT NULL
                         ORDER BY created_at DESC LIMIT 1"
                    ),
                    params![own.as_str()],
                    |row| row.get(0),
                )
                .optional()
            };
            let text = |value: Option<rusqlite::types::Value>| match value {
                Some(rusqlite::types::Value::Text(text)) if !text.is_empty() => Some(text),
                _ => None,
            };
            let handle: Option<String> = conn
                .query_row(
                    "SELECT handle FROM posts WHERE handle = ?1 COLLATE NOCASE LIMIT 1",
                    [own.as_str()],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(XAuthor {
                handle: handle.unwrap_or_else(|| own.as_str().to_owned()),
                name: text(newest("author_name")?),
                avatar_url: text(newest("avatar_url")?),
                verified: match newest("verified")? {
                    Some(rusqlite::types::Value::Integer(flag)) => Some(flag != 0),
                    _ => None,
                },
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_card_has_its_newest_counts_and_a_videos_first_frame() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO posts (id, handle, created_at, created_precision, text, media_type,
                                        has_link, is_reply, is_repost, quoted_id, first_seen_at,
                                        images, quoted_handle, quoted_text, author_name,
                                        avatar_url, verified)
                     VALUES ('1', 'me', '2026-12-12T10:00:00Z', 'exact', 'hi', 'video', 0, 0, 0,
                             '2', '2026-12-12T10:00:00Z',
                             '[\"https://pbs.twimg.com/amplify_video_thumb/1/a.jpg\"]', 'other',
                             'quoted words', 'Me Myself', 'https://pbs.twimg.com/profile_images/1/a.jpg', 1)",
                    [],
                )?;
                for (at, views) in [("2026-12-12T11:00:00Z", 10), ("2026-12-12T12:00:00Z", 40)] {
                    conn.execute(
                        "INSERT INTO metric_snapshots (post_id, captured_at, views) VALUES ('1', ?1, ?2)",
                        params![at, views],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let cards = store.x_cards(vec!["1".into(), "9".into()]).await.unwrap();
        assert_eq!(cards.len(), 1);
        let post = &cards["1"];
        assert_eq!(post.counts.views, Some(40));
        assert_eq!(post.media[0].kind, "video");
        assert_eq!(
            post.quoted.as_ref().unwrap().text.as_deref(),
            Some("quoted words")
        );
        let me = store.x_me(OwnHandle::from("ME")).await.unwrap();
        assert_eq!(me.handle, "me");
        assert_eq!(me.name.as_deref(), Some("Me Myself"));
        assert_eq!(me.verified, Some(true));
    }
}
