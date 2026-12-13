//! The only place a chat's tools write a file, and every write takes the permit that allowed it.
//!
//! `only_the_permit_holders_write_or_spawn` fails if a file is written anywhere else under
//! `tools/` or `chat/`. The one write without a permit is the undo record, and it goes only into
//! Asterick's own undo folder, under a name made of digits and safe characters.

use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::chat::{PathKey, Permit, key_of};
use crate::store::SessionId;

#[derive(Debug, thiserror::Error)]
pub enum FsError {
    #[error("that write was not allowed")]
    NotAllowed,
    #[error("the path now leads somewhere else than what was allowed")]
    Moved,
    #[error("{0}")]
    Io(String),
}

fn io(error: impl std::fmt::Display) -> FsError {
    FsError::Io(error.to_string())
}

/// The SHA-256 of `bytes`.
#[must_use]
pub fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

#[must_use]
pub fn hex(hash: &[u8; 32]) -> String {
    hash.iter()
        .fold(String::with_capacity(64), |mut out, byte| {
            use std::fmt::Write as _;
            let _ = write!(out, "{byte:02x}");
            out
        })
}

/// Writes `bytes` to `real` (the path as he wrote it, so a new file keeps its case), whose key
/// must be `key` and on `permit`: a temp file in the same folder, then a rename over the target.
pub fn write(permit: &Permit, key: &PathKey, real: &Path, bytes: &[u8]) -> Result<(), FsError> {
    if !permit.covers_write(key) {
        return Err(FsError::NotAllowed);
    }
    // Checked again just before the write, so a link swapped in while he decided gets nowhere.
    if key_of(real).map_err(io)? != *key {
        return Err(FsError::Moved);
    }
    let folder = real
        .parent()
        .ok_or_else(|| FsError::Io("the file has no folder".into()))?;
    std::fs::create_dir_all(folder).map_err(io)?;
    let name = real
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| FsError::Io("the file has no name".into()))?;
    let temp = folder.join(format!(
        ".{name}.asterick-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let written = (|| {
        let mut file = std::fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temp, real)
    })();
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temp);
        return Err(io(error));
    }
    Ok(())
}

/// Removes the file a write made, for an undo of a new file.
pub fn remove(permit: &Permit, key: &PathKey, real: &Path) -> Result<(), FsError> {
    if !permit.covers_write(key) {
        return Err(FsError::NotAllowed);
    }
    if key_of(real).map_err(io)? != *key {
        return Err(FsError::Moved);
    }
    std::fs::remove_file(real).map_err(io)
}

/// What an Undo of one edit needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UndoRecord {
    /// The path as it was written.
    pub path: PathBuf,
    /// The content before the edit; `None` for a new file.
    pub before: Option<String>,
    /// The hex hash of what the edit wrote: an Undo restores only while the file still has it.
    pub after_hash: String,
}

/// `<undo>/<session>/<call>.json`, with anything in the call id that is not a letter, a digit,
/// '-' or '_' replaced, so a call id cannot point outside the folder.
#[must_use]
pub fn undo_path(undo: &Path, session: SessionId, call: &str) -> PathBuf {
    let safe: String = call
        .chars()
        .take(80)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    undo.join(session.to_string()).join(format!("{safe}.json"))
}

pub fn save_undo(
    undo: &Path,
    session: SessionId,
    call: &str,
    record: &UndoRecord,
) -> Result<(), FsError> {
    let path = undo_path(undo, session, call);
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(io)?;
    }
    let text = serde_json::to_vec(record).map_err(io)?;
    std::fs::write(path, text).map_err(io)
}

pub fn load_undo(undo: &Path, session: SessionId, call: &str) -> Result<UndoRecord, FsError> {
    let text = std::fs::read(undo_path(undo, session, call)).map_err(io)?;
    serde_json::from_slice(&text).map_err(io)
}

/// After an Undo, so a second one finds nothing to restore.
pub fn forget_undo(undo: &Path, session: SessionId, call: &str) {
    let _ = std::fs::remove_file(undo_path(undo, session, call));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{Action, canon};

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asterick-fs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_write_needs_a_write_permit_for_that_path() {
        let dir = folder("permit");
        let real = dir.join("NewFile.txt");
        let key = canon(&dir, "NewFile.txt").unwrap();
        let reading = Permit::for_test(Action::Read { path: key.clone() });
        assert!(matches!(
            write(&reading, &key, &real, b"x"),
            Err(FsError::NotAllowed)
        ));
        assert!(!real.exists());
        let other = canon(&dir, "other.txt").unwrap();
        let wrong = Permit::for_test(Action::Write {
            path: other,
            diff: String::new(),
            before: None,
        });
        assert!(matches!(
            write(&wrong, &key, &real, b"x"),
            Err(FsError::NotAllowed)
        ));
        let right = Permit::for_test(Action::Write {
            path: key.clone(),
            diff: String::new(),
            before: None,
        });
        // The key must be the real path's.
        assert!(matches!(
            write(&right, &key, &dir.join("other.txt"), b"x"),
            Err(FsError::Moved)
        ));
        write(&right, &key, &real, b"hello").unwrap();
        assert_eq!(std::fs::read(&real).unwrap(), b"hello");
        // The new file keeps the case he wrote, and no temp file is left behind.
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["NewFile.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_call_id_cannot_leave_the_undo_folder() {
        let session: SessionId = serde_json::from_value(serde_json::json!(7)).unwrap();
        let path = undo_path(Path::new("c:/undo"), session, "../../x\\y:z");
        assert_eq!(
            path,
            Path::new("c:/undo").join("7").join("______x_y_z.json")
        );
    }
}
