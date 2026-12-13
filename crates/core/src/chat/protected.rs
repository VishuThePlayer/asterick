//! Paths that ask every time, whatever was granted and whatever the mode.

use super::paths::PathKey;

const KEY_EXTENSIONS: &[&str] = &[
    "pem", "key", "pfx", "p12", "crt", "cer", "der", "jks", "keystore", "ppk", "kdbx",
];
const KEY_NAMES: &[&str] = &["id_rsa", "id_ed25519", "id_ecdsa"];
const SIGN_IN_FOLDERS: &[&str] = &[".ssh", ".aws", ".gnupg", ".kube", ".docker"];
const SIGN_IN_FILES: &[&str] = &[".git-credentials", ".npmrc", ".pypirc", ".netrc", "_netrc"];
/// Browser profile stores, as whole parts in a row.
const BROWSER_STORES: &[&str] = &[
    "/google/chrome/user data/",
    "/microsoft/edge/user data/",
    "/mozilla/firefox/profiles/",
];
/// The job engine's credential vault and its key file.
const VAULT_FILES: &[&str] = &["vault.json", ".vault-key"];
const SYSTEM: &[&str] = &[
    "c:/windows",
    "c:/program files",
    "c:/program files (x86)",
    "c:/programdata",
];

/// Why this path asks every time, if it does. `asterick` is the server's own data and config.
#[must_use]
pub fn path_reason(path: &PathKey, asterick: &[PathKey]) -> Option<&'static str> {
    let name = path.name();
    if name.starts_with(".env") {
        return Some("may hold keys");
    }
    let extension = name.rsplit_once('.').map(|(_, extension)| extension);
    if extension.is_some_and(|extension| KEY_EXTENSIONS.contains(&extension))
        || KEY_NAMES.iter().any(|key| name.starts_with(key))
    {
        return Some("a key or certificate");
    }
    if path.parts().any(|part| SIGN_IN_FOLDERS.contains(&part)) || SIGN_IN_FILES.contains(&name) {
        return Some("sign-in data");
    }
    let whole = format!("{path}/");
    if BROWSER_STORES.iter().any(|store| whole.contains(store)) || VAULT_FILES.contains(&name) {
        return Some("saved sign-ins");
    }
    if name == "asterick.toml" {
        return Some("Asterick's own data");
    }
    if SYSTEM.iter().any(|root| path.is_under(root)) {
        return Some("a system folder");
    }
    if asterick.iter().any(|own| path.is_under(own.as_str())) {
        return Some("Asterick's own data");
    }
    if is_database(name) {
        return Some("a database (Asterick keeps its own data in one)");
    }
    None
}

/// A SQLite file or its journal or backup, wherever it is: Asterick's own database is one, and
/// a test copy of Asterick keeps its data somewhere this server's config does not name.
fn is_database(name: &str) -> bool {
    const ENDS: &[&str] = &[".sqlite", ".sqlite3", ".db", ".sqlite-wal", ".sqlite-shm", ".db-wal", ".db-shm"];
    ENDS.iter().any(|end| name.ends_with(end)) || name.contains(".sqlite.bak")
}

/// Asterick's own data: never read or changed by a chat, whatever he answers.
#[must_use]
pub fn is_own(path: &PathKey, asterick: &[PathKey]) -> bool {
    asterick.iter().any(|own| path.is_under(own.as_str()))
}

/// The same for a write, which also asks inside a `.git` folder.
#[must_use]
pub fn write_reason(path: &PathKey, asterick: &[PathKey]) -> Option<&'static str> {
    path_reason(path, asterick).or_else(|| {
        path.parts()
            .any(|part| part == ".git")
            .then_some("git's own files (a hook here runs as you)")
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::chat::paths::canon;

    fn key(path: &str) -> PathKey {
        canon(Path::new("c:/"), path).unwrap()
    }

    #[test]
    fn each_row_has_its_reason() {
        let own = [key("c:/users/me/asterick-data")];
        for (path, reason) in [
            ("c:/coding/a/.env", Some("may hold keys")),
            ("c:/coding/a/.env.local", Some("may hold keys")),
            ("c:/coding/a/certs/server.PEM", Some("a key or certificate")),
            ("c:/users/me/id_ed25519.pub", Some("a key or certificate")),
            ("c:/users/me/.ssh/config", Some("sign-in data")),
            ("c:/users/me/.npmrc", Some("sign-in data")),
            (
                "c:/users/me/appdata/local/google/chrome/user data/default/cookies",
                Some("saved sign-ins"),
            ),
            ("c:/coding/asterick/jobs/data/vault.json", Some("saved sign-ins")),
            ("c:/windows/system32/drivers/etc/hosts", Some("a system folder")),
            ("c:/programdata/x", Some("a system folder")),
            ("c:/users/me/asterick-data/asterick.db", Some("Asterick's own data")),
            ("c:/coding/asterick/data/asterick.sqlite", Some("a database (Asterick keeps its own data in one)")),
            ("c:/coding/asterick/data/asterick.sqlite.bak-20261211-2131", Some("a database (Asterick keeps its own data in one)")),
            ("c:/coding/asterick/asterick.toml", Some("Asterick's own data")),
            ("c:/coding/a/src/main.rs", None),
            ("c:/coding/a/environment.md", None),
            ("c:/coding/a/keys.rs", None),
            ("c:/coding/windows/x", None),
            ("c:/users/me/asterick-data2/x", None),
        ] {
            assert_eq!(path_reason(&key(path), &own), reason, "{path}");
        }
    }

    #[test]
    fn git_s_own_files_ask_for_writes_only() {
        let hook = key("c:/coding/a/.git/hooks/pre-commit");
        assert_eq!(path_reason(&hook, &[]), None);
        assert_eq!(
            write_reason(&hook, &[]),
            Some("git's own files (a hook here runs as you)")
        );
        assert_eq!(write_reason(&key("c:/coding/a/.gitignore"), &[]), None);
        assert_eq!(write_reason(&key("c:/coding/a/.env"), &[]), Some("may hold keys"));
    }
}
