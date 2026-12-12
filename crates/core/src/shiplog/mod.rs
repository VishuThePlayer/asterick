//! Posts made from his own work (`docs/design/todo-x-growth-voice.md` sections 2, 3 and 6): the
//! day's ship log from his repos, the weekly post, the Sunday week plan, the monthly encore,
//! the remix beta, the format library from his home feed, and when to post.
//!
//! Each made story is drafted like a build-in-public episode: its facts are the only material its
//! drafts may use, so the claim check, the house rules, the copy guard and the posts gate apply.

pub mod capture;
pub mod collect;
pub mod formats;
pub mod guard;
pub mod make;
pub mod pick;
pub mod playbook;
pub mod proof;
pub mod remix;
pub mod shots;
pub mod timing;

use crate::store::MediaFile;
use crate::trace::{self, Kind, Line, State};

/// A Read step on the story's timeline listing what its drafts were given: each fact, and each
/// file of his a post of it may show.
pub async fn material_step(material: &str, media: &[MediaFile]) {
    let step = trace::begin(Kind::Read).await;
    let mut lines: Vec<Line> = material
        .lines()
        .filter_map(|line| line.strip_prefix("- "))
        .map(|fact| Line::new(None, "fact", fact))
        .collect();
    let facts = lines.len();
    lines.extend(
        media
            .iter()
            .map(|file| Line::new(None, file.kind.clone(), file.why.clone())),
    );
    let summary = if media.is_empty() {
        format!("Material: {facts} facts from his own work")
    } else {
        format!(
            "Material: {facts} facts from his own work and {} files to show",
            media.len()
        )
    };
    step.end(State::Ok, summary, None, lines).await;
}
