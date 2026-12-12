//! X Lab: collecting X posts and learning what makes them perform.

pub mod checker;
pub mod publish;
pub mod verify;

/// System prompt of the X Manager conversation.
pub const X_MANAGER_PROMPT: &str = include_str!("../../prompts/x_manager.md");

use std::fmt::Write as _;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::store::{OwnHandle, Store, StoreError};

/// A search's `Timeline::page` starts with this, whichever backend ran it.
pub const SEARCH_PAGE_PREFIX: &str = "search:";

/// One read of an X page, as returned by the extension's `x_read_timeline` tool.
#[derive(Debug, Clone, Deserialize)]
pub struct Timeline {
    /// The page that was read; which posts are replies depends on it.
    #[serde(default)]
    pub page: String,
    /// `html` for the tab-free read, `page` when a tab was used.
    #[serde(default)]
    pub via: Option<String>,
    pub captured_at: DateTime<Utc>,
    pub profile_followers: Option<u64>,
    pub stopped_by_wall: bool,
    pub posts: Vec<Post>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[allow(
    clippy::struct_excessive_bools,
    reason = "mirrors the extension's JSON"
)]
pub struct Post {
    pub id: String,
    pub handle: String,
    #[serde(default)]
    pub author: String,
    pub created_at: Option<DateTime<Utc>>,
    pub text: String,
    pub replies: Option<u64>,
    pub reposts: Option<u64>,
    pub likes: Option<u64>,
    pub views: Option<u64>,
    pub media_type: String,
    pub has_link: bool,
    pub is_repost: bool,
    pub is_reply: bool,
    pub quoted_id: Option<String>,
    pub is_ad: bool,
    /// The post's own pictures, from `pbs.twimg.com/media`.
    #[serde(default)]
    pub images: Vec<String>,
    /// The post it quotes, as far as the page showed it: the embedded copy has the author, the
    /// text and the pictures, and none of the counts.
    #[serde(default)]
    pub quoted_handle: Option<String>,
    #[serde(default)]
    pub quoted_text: Option<String>,
    #[serde(default)]
    pub quoted_images: Vec<String>,
    /// The author's picture, from `pbs.twimg.com/profile_images`, when the page showed it.
    #[serde(default)]
    pub avatar: Option<String>,
    /// The verified mark beside the name; `None` when the markup did not say.
    #[serde(default)]
    pub verified: Option<bool>,
    /// The author's followers, when the read carried them (a search does; a profile page's count
    /// is the page's `profile_followers`).
    #[serde(default)]
    pub author_followers: Option<u64>,
}

impl Timeline {
    /// Each reply on the page with the post it answers. On a replies page every reply sits right
    /// under its parent, whether or not X flagged it, so a post by the page's owner directly under
    /// another author's post is a reply to it.
    pub(crate) fn reply_links(&self) -> Vec<(&Post, &Post)> {
        let posts: Vec<&Post> = self.posts.iter().filter(|post| !post.is_ad).collect();
        let owner = self
            .page
            .strip_suffix("/with_replies")
            .and_then(|page| page.rsplit('/').next());
        posts
            .iter()
            .enumerate()
            .filter_map(|(index, &post)| {
                let parent = if post.is_reply {
                    posts[..index]
                        .iter()
                        .rev()
                        .find(|other| other.handle != post.handle)
                } else if !post.is_repost
                    && owner.is_some_and(|owner| post.handle.eq_ignore_ascii_case(owner))
                {
                    index
                        .checked_sub(1)
                        .and_then(|above| posts.get(above))
                        .filter(|above| above.handle != post.handle && !above.is_repost)
                } else {
                    None
                };
                parent.map(|parent| (post, *parent))
            })
            .collect()
    }
}

#[derive(Debug, Serialize)]
pub struct Refreshed {
    pub seen: usize,
    pub new: usize,
}

#[derive(Debug, thiserror::Error)]
pub enum RefreshError {
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Reads a profile once through the browser extension and stores a metric snapshot for every
/// post on it. Run on a schedule, this builds each post's view curve.
pub async fn refresh_profile(
    bridge: &BridgeClient,
    read: XRead,
    store: &Store,
    handle: &OwnHandle,
) -> Result<Refreshed, RefreshError> {
    let mut refreshed = Refreshed { seen: 0, new: 0 };
    // Posts, then replies: the replies tab also shows each parent, which links and measures them.
    for page in [
        format!("https://x.com/{handle}"),
        format!("https://x.com/{handle}/with_replies"),
    ] {
        let timeline = bridge.read_timeline(read, &page, 3, false).await?;
        refreshed.seen += timeline.posts.len();
        refreshed.new += record_own_page(store, timeline, handle).await?;
    }
    Ok(refreshed)
}

/// Stores a read of the user's own profile. Posts the user sent from a draft may be on it, so
/// every post still being looked for is checked against what is now stored. Returns how many of
/// the user's posts are new.
pub async fn record_own_page(
    store: &Store,
    timeline: Timeline,
    handle: &OwnHandle,
) -> Result<usize, StoreError> {
    let own: Vec<String> = timeline
        .posts
        .iter()
        .filter(|post| post.handle.eq_ignore_ascii_case(handle.as_str()))
        .map(|post| post.id.clone())
        .collect();
    let new_posts = store.record_timeline(timeline).await?;
    let mut new = 0;
    for post in new_posts.into_iter().filter(|post| own.contains(post)) {
        new += 1;
        store
            .add_feed(crate::store::FeedKind::Performance, post)
            .await?;
    }
    checker::settle(store, handle, None, None).await?;
    store.mark_replied(handle.clone()).await?;
    Ok(new)
}

/// A few lines of current state for the X Manager's system prompt, computed from the database
/// each turn so the conversation never needs the feed in its history.
pub async fn state_brief(store: &Store, handle: &OwnHandle) -> Result<String, StoreError> {
    let drafts = store.open_drafts().await?;
    let waiting = drafts
        .iter()
        .filter(|draft| draft.status == crate::store::DraftStatus::Proposed)
        .count();
    let posts = store.own_posts(handle.clone(), 1).await?;
    let mut brief = format!(
        "Current state ({}):\n- drafts waiting for his decision: {waiting}\n",
        Utc::now().format("%Y-%m-%d %H:%M UTC")
    );
    if let Some(post) = posts.first() {
        let first_line = post.text.lines().next().unwrap_or_default();
        let _ = writeln!(
            brief,
            "- his latest post: \"{first_line}\", {} views, {} likes",
            post.views.unwrap_or(0),
            post.likes.unwrap_or(0)
        );
        if let Some(followers) = post.followers {
            let _ = writeln!(brief, "- followers: {followers}");
        }
    }
    let rules = store.rules().await?;
    let active = rules.iter().filter(|rule| rule.status == "active").count();
    let _ = writeln!(brief, "- learned rules in use: {active}");
    Ok(brief)
}
