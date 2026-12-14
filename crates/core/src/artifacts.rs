//! Artifacts: titled sets of files from one answer (a model's named fences, or a Gemini Canvas).
//! The UI reads them from the reply's text; the server checks each path here before Save to
//! folder writes it through `write_file`, so a bad name never reaches the tool.

/// The most files one Save writes, and the largest file, in bytes.
pub const MAX_FILES: usize = 20;
pub const MAX_FILE_BYTES: usize = 512 * 1024;

/// Names Windows keeps for devices, with or without an extension.
const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// `path` as a relative path with forward slashes, or None when it could leave the folder or is
/// not a name Windows can hold: absolute, a drive letter, `..`, a reserved name, a trailing dot or
/// space, a character Windows refuses, or over 200 characters.
#[must_use]
pub fn safe_path(path: &str) -> Option<String> {
    let path = path.trim().replace('\\', "/");
    if path.is_empty()
        || path.len() > 200
        || path.starts_with('/')
        || path.contains(':')
        || path.chars().any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return None;
    }
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty() && *part != ".").collect();
    let fine = |part: &&str| {
        let stem = part.split('.').next().unwrap_or_default().to_ascii_lowercase();
        // A trailing dot also catches "..".
        !part.ends_with('.') && !part.ends_with(' ') && !RESERVED.contains(&stem.as_str())
    };
    (!parts.is_empty() && parts.iter().all(fine)).then(|| parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_relative_path_is_safe() {
        assert_eq!(safe_path("src/App.tsx").as_deref(), Some("src/App.tsx"));
        assert_eq!(safe_path("src\\components\\./Hero.jsx").as_deref(), Some("src/components/Hero.jsx"));
        for bad in [
            "", "/etc/passwd", "C:/Windows/x.txt", "c:x", "../up.txt", "a/../../b", "CON", "con.txt",
            "a/lpt1.js", "name.", "dir /x.txt", "a|b", "what?.md",
        ] {
            assert_eq!(safe_path(bad), None, "{bad}");
        }
        assert_eq!(safe_path(&"a".repeat(201)), None);
    }
}
