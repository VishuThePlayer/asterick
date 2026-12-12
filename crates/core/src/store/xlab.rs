use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::Serialize;

use super::{OwnHandle, Store, StoreError};
use crate::xlab::Timeline;

impl Store {
    /// Inserts unseen posts and one metric snapshot per post. Returns the IDs of new posts.
    pub async fn record_timeline(&self, timeline: Timeline) -> Result<Vec<String>, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let new_posts = write_timeline(&tx, &timeline)?;
            tx.commit()?;
            Ok(new_posts)
        })
        .await
    }
}

/// Where a page's posts were first seen: a search, his home timeline, or an account's profile.
fn seen_via(page: &str) -> &'static str {
    if page.starts_with(crate::xlab::SEARCH_PAGE_PREFIX) {
        "search"
    } else if page.trim_end_matches('/').ends_with("x.com/home") {
        "feed"
    } else {
        "profile"
    }
}

pub(super) fn write_timeline(
    conn: &rusqlite::Connection,
    timeline: &Timeline,
) -> rusqlite::Result<Vec<String>> {
    let mut new_posts = Vec::new();
    {
        let mut insert_post = conn.prepare_cached(
            "INSERT INTO posts (id, handle, created_at, created_precision, text, media_type,
                                has_link, is_reply, is_repost, quoted_id, first_seen_at,
                                author_name, avatar_url, verified, seen_via)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT (id) DO NOTHING",
        )?;
        // A post stored before the card's details were read gains them; a read that did not
        // see one keeps what is there.
        let mut fix_author = conn.prepare_cached(
            "UPDATE posts SET author_name = COALESCE(?2, author_name),
                              avatar_url = COALESCE(?3, avatar_url),
                              verified = COALESCE(?4, verified)
             WHERE id = ?1",
        )?;
        // A post already stored may have been read before the reader told a quote from its own link.
        let mut fix_quote = conn.prepare_cached(
            "UPDATE posts SET quoted_id = ?2 WHERE id = ?1 AND (quoted_id IS NULL OR quoted_id = id)",
        )?;
        let mut insert_snapshot = conn.prepare_cached(
            "INSERT INTO metric_snapshots (post_id, captured_at, replies, reposts, likes,
                                           views, followers_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )?;
        for post in timeline.posts.iter().filter(|post| !post.is_ad) {
            let precision = if post.created_at.is_some() {
                "exact"
            } else {
                "unknown"
            };
            // No post quotes itself; a reader that says so has taken the post's own link for a quote.
            let quoted_id = post.quoted_id.as_ref().filter(|quoted| **quoted != post.id);
            let name = Some(post.author.trim()).filter(|name| !name.is_empty());
            let avatar = post
                .avatar
                .as_deref()
                .filter(|url| url.starts_with("https://pbs.twimg.com/profile_images/"));
            let inserted = insert_post.execute(params![
                post.id,
                post.handle,
                post.created_at,
                precision,
                post.text,
                post.media_type,
                post.has_link,
                post.is_reply,
                post.is_repost,
                quoted_id,
                timeline.captured_at,
                name,
                avatar,
                post.verified,
                seen_via(&timeline.page),
            ])?;
            if let (0, Some(quoted)) = (inserted, quoted_id) {
                fix_quote.execute(params![post.id, quoted])?;
            }
            if inserted == 0 {
                fix_author.execute(params![post.id, name, avatar, post.verified])?;
            }
            if inserted > 0 {
                new_posts.push(post.id.clone());
            }
            keep_context(conn, post)?;
            insert_snapshot.execute(params![
                post.id,
                timeline.captured_at,
                post.replies,
                post.reposts,
                post.likes,
                post.views,
                timeline.profile_followers,
            ])?;
        }
    }
    link_replies(conn, timeline)?;
    Ok(new_posts)
}

/// Stores what a post shows beyond its text. A post stored before pictures and quotes were read
/// gains them the next time it is seen; a read that found none leaves what is there.
fn keep_context(conn: &rusqlite::Connection, post: &crate::xlab::Post) -> rusqlite::Result<()> {
    if post.images.is_empty() && post.quoted_text.is_none() && post.quoted_images.is_empty() {
        return Ok(());
    }
    conn.prepare_cached(
        "UPDATE posts SET images = ?2, quoted_handle = ?3, quoted_text = ?4, quoted_images = ?5
         WHERE id = ?1",
    )?
    .execute(params![
        post.id,
        serde_json::to_string(&post.images).unwrap_or_else(|_| "[]".to_owned()),
        post.quoted_handle,
        post.quoted_text,
        serde_json::to_string(&post.quoted_images).unwrap_or_else(|_| "[]".to_owned()),
    ])?;
    Ok(())
}

/// The URLs in a stored JSON array; anything unreadable is no pictures.
pub(super) fn urls(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

pub(super) const POST_SELECT: &str = "SELECT p.id, p.created_at, p.text, p.media_type, p.is_reply,
            m.views, m.likes, m.replies, m.reposts, m.followers_at, m.captured_at,
            (SELECT COUNT(*) FROM metric_snapshots WHERE post_id = p.id),
            p.reply_to_handle,
            (SELECT views FROM metric_snapshots WHERE post_id = p.reply_to_id
             ORDER BY captured_at DESC LIMIT 1)
     FROM posts p
     LEFT JOIN metric_snapshots m ON m.rowid = (
         SELECT rowid FROM metric_snapshots WHERE post_id = p.id ORDER BY captured_at DESC LIMIT 1)";

pub(super) fn post_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PostSummary> {
    Ok(PostSummary {
        id: row.get(0)?,
        created_at: row.get(1)?,
        text: row.get(2)?,
        media_type: row.get(3)?,
        is_reply: row.get(4)?,
        views: row.get(5)?,
        likes: row.get(6)?,
        replies: row.get(7)?,
        reposts: row.get(8)?,
        followers: row.get(9)?,
        captured_at: row.get(10)?,
        snapshots: row.get(11)?,
        reply_to_handle: row.get(12)?,
        parent_views: row.get(13)?,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct PostSummary {
    pub id: String,
    pub created_at: Option<DateTime<Utc>>,
    pub text: String,
    pub media_type: Option<String>,
    pub is_reply: bool,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub replies: Option<i64>,
    pub reposts: Option<i64>,
    /// The author's follower count when the latest snapshot was taken.
    pub followers: Option<i64>,
    pub captured_at: Option<DateTime<Utc>>,
    pub snapshots: i64,
    /// For replies: whom it answered, and that post's latest view count.
    pub reply_to_handle: Option<String>,
    pub parent_views: Option<i64>,
}

impl Store {
    /// `(id, text)` of the posts stored in the last `window`, to compare drafts against.
    pub async fn recent_post_texts(
        &self,
        window: chrono::TimeDelta,
    ) -> Result<Vec<(String, String)>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, text FROM posts WHERE first_seen_at >= ?1 AND is_repost = 0",
            )?;
            let rows =
                statement.query_map([Utc::now() - window], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// The user's own posts, newest first, each with its most recent metric snapshot.
    pub async fn own_posts(
        &self,
        handle: OwnHandle,
        limit: usize,
    ) -> Result<Vec<PostSummary>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{POST_SELECT} WHERE p.handle = ?1 COLLATE NOCASE AND p.is_repost = 0
                 ORDER BY p.created_at DESC LIMIT ?2"
            ))?;
            let rows = statement.query_map(params![handle.as_str(), limit], post_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}

/// Ties each reply to the post it answers, and to the suggestion it was posted from.
fn link_replies(conn: &rusqlite::Connection, timeline: &Timeline) -> rusqlite::Result<()> {
    for (reply, parent) in timeline.reply_links() {
        conn.execute(
            "UPDATE posts SET reply_to_id = ?2, reply_to_handle = ?3, is_reply = 1
             WHERE id = ?1 AND reply_to_id IS NULL",
            params![reply.id, parent.id, parent.handle],
        )?;
        conn.execute(
            "UPDATE reply_suggestions SET post_id = ?1
             WHERE post_id IS NULL AND parent_id = ?2
               AND substr(lower(trim(text)), 1, 40) = substr(lower(trim(?3)), 1, 40)",
            params![reply.id, parent.id, reply.text],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timeline() -> Timeline {
        serde_json::from_str(
            r#"{
                "page": "https://x.com/_igmoni",
                "captured_at": "2026-12-09T23:00:00Z",
                "profile_followers": 447,
                "stopped_by_wall": false,
                "posts": [
                    {"id": "1", "url": "u", "handle": "_igmoni", "author": "Mohan",
                     "created_at": "2026-12-09T02:38:00.000Z", "text": "Introducing Vector UI",
                     "replies": 13, "reposts": 17, "likes": 27, "bookmarks": null, "views": 1740,
                     "media_type": "video", "has_link": true, "is_pinned": true, "is_repost": false,
                     "reposted_by": null, "is_reply": false, "quoted_id": null, "is_ad": false},
                    {"id": "2", "url": "u", "handle": "brand", "author": "Brand",
                     "created_at": null, "text": "Buy now", "replies": null, "reposts": null,
                     "likes": null, "bookmarks": null, "views": null, "media_type": "none",
                     "has_link": true, "is_pinned": false, "is_repost": false, "reposted_by": null,
                     "is_reply": false, "quoted_id": null, "is_ad": true}
                ]
            }"#,
        )
        .unwrap()
    }

    #[tokio::test]
    async fn a_post_never_quotes_itself_and_a_later_read_stores_the_real_quote() {
        let quoted = |id: &str| {
            let mut timeline = timeline();
            timeline.posts[0].quoted_id = Some(id.to_owned());
            timeline
        };
        let stored = |store: &Store| {
            let store = store.clone();
            async move {
                store
                    .call(|conn| {
                        Ok(conn.query_row(
                            "SELECT quoted_id FROM posts WHERE id = '1'",
                            [],
                            |row| row.get::<_, Option<String>>(0),
                        )?)
                    })
                    .await
                    .unwrap()
            }
        };
        let store = Store::open_in_memory().unwrap();
        store.record_timeline(quoted("1")).await.unwrap();
        assert_eq!(stored(&store).await, None);
        store.record_timeline(quoted("9")).await.unwrap();
        assert_eq!(stored(&store).await.as_deref(), Some("9"));
        // Once the real quote is stored, a later read does not replace it.
        store.record_timeline(quoted("7")).await.unwrap();
        assert_eq!(stored(&store).await.as_deref(), Some("9"));
    }

    #[tokio::test]
    async fn stores_new_posts_once_and_snapshots_every_read() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.record_timeline(timeline()).await.unwrap(), ["1"]);
        assert_eq!(
            store.record_timeline(timeline()).await.unwrap(),
            Vec::<String>::new()
        );

        let (posts, snapshots): (i64, i64) = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT (SELECT COUNT(*) FROM posts), (SELECT COUNT(*) FROM metric_snapshots)",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .await
            .unwrap();
        assert_eq!((posts, snapshots), (1, 2));
    }

    #[tokio::test]
    async fn replies_link_to_their_parent_and_suggestion() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO reply_suggestions (parent_id, kind, text, created_at)
                     VALUES ('p1', 'question', 'does it run offline?', ?1)",
                    [Utc::now()],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let page: Timeline = serde_json::from_str(
            r#"{"captured_at":"2026-12-10T10:00:00Z","profile_followers":28,"stopped_by_wall":false,
                "posts":[
                  {"id":"p1","handle":"bigacct","created_at":null,"text":"we shipped it","replies":40,
                   "reposts":2,"likes":90,"bookmarks":null,"views":12000,"media_type":"none",
                   "has_link":false,"is_repost":false,"is_reply":false,"quoted_id":null,"is_ad":false},
                  {"id":"r1","handle":"vishubissa1","created_at":null,"text":"Does it run offline?",
                   "replies":0,"reposts":0,"likes":3,"bookmarks":null,"views":800,"media_type":"none",
                   "has_link":false,"is_repost":false,"is_reply":true,"quoted_id":null,"is_ad":false}]}"#,
        )
        .unwrap();
        store.record_timeline(page).await.unwrap();

        let replies = store.own_posts("vishubissa1".into(), 5).await.unwrap();
        assert_eq!(replies[0].reply_to_handle.as_deref(), Some("bigacct"));
        assert_eq!(replies[0].parent_views, Some(12000));
        let used: Option<String> = store
            .call(|conn| {
                Ok(
                    conn.query_row("SELECT post_id FROM reply_suggestions", [], |row| {
                        row.get(0)
                    })?,
                )
            })
            .await
            .unwrap();
        assert_eq!(used.as_deref(), Some("r1"));
    }

    #[tokio::test]
    async fn on_a_replies_page_a_post_under_someone_elses_is_a_reply_whatever_x_flagged() {
        let article = |id: &str, handle: &str, repost: bool| {
            serde_json::json!({
                "id": id, "handle": handle, "created_at": null, "text": format!("post {id}"),
                "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": 10,
                "media_type": "none", "has_link": false, "is_repost": repost,
                "is_reply": false, "quoted_id": null, "is_ad": false
            })
        };
        let page: Timeline = serde_json::from_value(serde_json::json!({
            "page": "https://x.com/me/with_replies", "captured_at": "2026-12-11T10:00:00Z",
            "profile_followers": 28, "stopped_by_wall": false,
            "posts": [
                article("p1", "ann", false), article("r1", "me", false),
                article("p2", "bob", false), article("r2", "me", false),
                article("p3", "cy", false), article("r3", "me", false),
                article("p4", "dee", true), article("o4", "me", false),
            ],
        }))
        .unwrap();
        let links: Vec<_> = page
            .reply_links()
            .iter()
            .map(|(reply, parent)| (reply.id.as_str(), parent.id.as_str()))
            .collect();
        assert_eq!(links, [("r1", "p1"), ("r2", "p2"), ("r3", "p3")]);

        let store = Store::open_in_memory().unwrap();
        store.record_timeline(page).await.unwrap();
        let mine = store.own_posts("me".into(), 10).await.unwrap();
        let replies: Vec<_> = mine
            .iter()
            .filter(|post| post.is_reply)
            .map(|post| post.id.as_str())
            .collect();
        assert_eq!(replies.len(), 3);
        assert!(mine.iter().any(|post| post.id == "o4" && !post.is_reply));
    }
}
