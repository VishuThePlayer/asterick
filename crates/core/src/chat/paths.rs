//! The one form every path rule compares: `PathKey`.

use std::fmt;
use std::path::{Component, Path, PathBuf, Prefix};

/// An absolute path with links and junctions resolved, in lower case, with '/' between parts and
/// none at the end. Made only by `canon`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PathKey(String);

impl PathKey {
    /// Whole parts only: `c:/coding/a/src` is under `c:/coding/a`, `c:/coding/a2` is not.
    #[must_use]
    pub fn is_under(&self, root: &str) -> bool {
        self.0 == root
            || (self.0.len() > root.len()
                && self.0.starts_with(root)
                && self.0.as_bytes()[root.len()] == b'/')
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The parts between the slashes, the drive first.
    pub fn parts(&self) -> impl Iterator<Item = &str> {
        self.0.split('/')
    }

    /// The last part: the file or folder name.
    #[must_use]
    pub fn name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or_default()
    }
}

impl fmt::Display for PathKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PathError {
    #[error("network and device paths are not allowed")]
    Device,
    #[error("a name with ':' in it is not allowed (an alternate data stream)")]
    Stream,
    #[error("a name ending in '.' or ' ' is not allowed")]
    TrailingDot,
    #[error("{0} is a reserved name on Windows")]
    Reserved(String),
    #[error("the path is not absolute")]
    Relative,
    #[error("the path could not be resolved: {0}")]
    Unresolved(String),
}

/// `given` as a key, joined to `workdir` when it is relative.
pub fn canon(workdir: &Path, given: &str) -> Result<PathKey, PathError> {
    // `\\server\share`, `\\?\` and `\\.\` in either slash; checked on the text, before the join
    // can turn one into something else.
    let lead: String = given.chars().take(2).collect();
    if matches!(lead.as_str(), "\\\\" | "//" | "\\/" | "/\\") {
        return Err(PathError::Device);
    }
    let given = Path::new(given);
    let joined = if given.is_absolute() {
        given.to_path_buf()
    } else {
        workdir.join(given)
    };
    key_of(&joined)
}

/// An absolute path as a key.
pub fn key_of(path: &Path) -> Result<PathKey, PathError> {
    let plain = lexical(path)?;
    let resolved = resolve(&plain)?;
    let text = resolved
        .to_str()
        .ok_or_else(|| PathError::Unresolved("the name is not valid text".to_owned()))?;
    let mut key = text.replace('\\', "/").to_lowercase();
    while key.ends_with('/') {
        key.pop();
    }
    if key.is_empty() {
        // The root of a Unix file system.
        key.push('/');
    }
    Ok(PathKey(key))
}

/// Resolves "." and ".." in the text and refuses the names Windows reads as something else.
fn lexical(path: &Path) -> Result<PathBuf, PathError> {
    let mut out = PathBuf::new();
    let mut rooted = false;
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::Disk(_) => out.push(prefix.as_os_str()),
                _ => return Err(PathError::Device),
            },
            Component::RootDir => {
                rooted = true;
                out.push(component.as_os_str());
            }
            Component::CurDir => {}
            Component::ParentDir => {
                // Never above the root.
                out.pop();
            }
            Component::Normal(name) => {
                let name = name
                    .to_str()
                    .ok_or_else(|| PathError::Unresolved("the name is not valid text".to_owned()))?;
                check_name(name)?;
                out.push(name);
            }
        }
    }
    if !rooted || !out.is_absolute() {
        return Err(PathError::Relative);
    }
    Ok(out)
}

const RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "conin$", "conout$", "com1", "com2", "com3", "com4", "com5",
    "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7",
    "lpt8", "lpt9",
];

fn check_name(name: &str) -> Result<(), PathError> {
    if name.contains(':') {
        return Err(PathError::Stream);
    }
    // Windows opens ".env." and ".env " as ".env".
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(PathError::TrailingDot);
    }
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    if RESERVED.contains(&stem.to_lowercase().as_str()) {
        return Err(PathError::Reserved(name.to_owned()));
    }
    Ok(())
}

/// Canonicalizes the deepest part that exists, which resolves links, junctions and short names,
/// then adds back the parts that do not exist yet.
fn resolve(plain: &Path) -> Result<PathBuf, PathError> {
    let mut existing = plain.to_path_buf();
    let mut missing = Vec::new();
    // `symlink_metadata`, so a link that points nowhere counts as there and fails to resolve.
    while std::fs::symlink_metadata(&existing).is_err() {
        let Some(name) = existing.file_name().map(ToOwned::to_owned) else {
            break;
        };
        missing.push(name);
        if !existing.pop() {
            break;
        }
    }
    let real = std::fs::canonicalize(&existing)
        .map_err(|error| PathError::Unresolved(error.to_string()))?;
    let mut out = plain_form(&real)?;
    for name in missing.into_iter().rev() {
        out.push(name);
    }
    Ok(out)
}

/// `\\?\C:\x` as `C:\x`; a path that resolved onto a network share is refused.
fn plain_form(real: &Path) -> Result<PathBuf, PathError> {
    let mut components = real.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Ok(real.to_path_buf());
    };
    match prefix.kind() {
        Prefix::Disk(_) => Ok(real.to_path_buf()),
        Prefix::VerbatimDisk(drive) => {
            let mut out = PathBuf::from(format!("{}:\\", char::from(drive)));
            for component in components {
                if let Component::Normal(name) = component {
                    out.push(name);
                }
            }
            Ok(out)
        }
        _ => Err(PathError::Device),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the temp folder, with a file and a sub-folder in it.
    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asterick-paths-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/Main.rs"), "fn main() {}").unwrap();
        dir
    }

    #[test]
    fn whole_parts_only() {
        let key = PathKey("c:/coding/a/src".into());
        assert!(key.is_under("c:/coding/a"));
        assert!(key.is_under("c:/coding/a/src"));
        assert!(!key.is_under("c:/coding/a/sr"));
        assert!(!PathKey("c:/coding/a2".into()).is_under("c:/coding/a"));
        assert!(PathKey("c:/x".into()).is_under("c:"));
    }

    #[test]
    fn relative_paths_join_the_workdir_in_one_form() {
        let dir = folder("join");
        let root = key_of(&dir).unwrap();
        let file = canon(&dir, "src/../SRC/./main.RS").unwrap();
        assert_eq!(file.as_str(), format!("{root}/src/main.rs"));
        assert!(file.is_under(root.as_str()));
        assert!(!file.as_str().contains('\\'));
        // A file that does not exist yet keeps its name under its real folder.
        let new = canon(&dir, "src/new/Lib.rs").unwrap();
        assert_eq!(new.as_str(), format!("{root}/src/new/lib.rs"));
        // ".." past the workdir leaves it.
        assert!(!canon(&dir, "../outside.txt").unwrap().is_under(root.as_str()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_windows_reads_as_something_else_are_refused() {
        let dir = folder("refused");
        for (given, error) in [
            (r"\\server\share\x", PathError::Device),
            (r"\\?\C:\x", PathError::Device),
            (r"\\.\pipe\x", PathError::Device),
            ("//server/share", PathError::Device),
            ("src/main.rs:secret", PathError::Stream),
            (".env.", PathError::TrailingDot),
            (".env ", PathError::TrailingDot),
            ("src/NUL.txt", PathError::Reserved("NUL.txt".into())),
            ("com1", PathError::Reserved("com1".into())),
        ] {
            assert_eq!(canon(&dir, given), Err(error), "{given}");
        }
        assert!(canon(&dir, "console.txt").is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_relative_workdir_is_refused() {
        assert_eq!(canon(Path::new("rel"), "x"), Err(PathError::Relative));
    }
}
