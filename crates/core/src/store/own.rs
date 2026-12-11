//! The user's own handle as a type. `posts` also holds other accounts' posts (the parents of the
//! user's replies, and everything the reply loop reads), so every query that means "my posts"
//! takes this instead of a bare string.

use std::fmt;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnHandle(Arc<str>);

impl OwnHandle {
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<&str> for OwnHandle {
    /// `handle` as written in the config, with or without the `@`.
    fn from(handle: &str) -> Self {
        Self(handle.trim().trim_start_matches('@').into())
    }
}

impl fmt::Display for OwnHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
