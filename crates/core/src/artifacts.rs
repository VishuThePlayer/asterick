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

/// A file name from the first words of `text` and the end of `id`: "red-fox-at-dawn-1a2b3c".
#[must_use]
pub fn file_stem(text: &str, id: &str) -> String {
    let words: Vec<String> = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(5)
        .map(str::to_ascii_lowercase)
        .collect();
    let mut stem = words.join("-");
    stem.truncate(40);
    let stem = stem.trim_end_matches('-');
    let tail: String = id
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .filter(char::is_ascii_alphanumeric)
        .collect();
    match (stem.is_empty(), tail.is_empty()) {
        (true, true) => "picture".to_owned(),
        (true, false) => tail,
        (false, true) => stem.to_owned(),
        (false, false) => format!("{stem}-{tail}"),
    }
}

/// The name a fence's info string gives it: `title="..."`, `file="..."`, `path="..."`, or
/// `lang:path`.
fn fence_name(info: &str) -> Option<String> {
    for key in ["title=\"", "file=\"", "filename=\"", "path=\""] {
        if let Some(start) = info.find(key) {
            let rest = &info[start + key.len()..];
            return rest.split('"').next().filter(|name| !name.is_empty()).map(str::to_owned);
        }
    }
    let (_, path) = info.trim().split_once(':')?;
    (path.contains('.') && !path.contains(char::is_whitespace)).then(|| path.to_owned())
}

/// The named fences of `text`: (first line, last line, name).
fn named_fences(lines: &[&str]) -> Vec<(usize, usize, String)> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        let line = lines[at].trim_start();
        let ticks = line.chars().take_while(|c| *c == '`').count();
        if ticks < 3 {
            at += 1;
            continue;
        }
        let fence = &line[..ticks];
        let info = &line[ticks..];
        let close = (at + 1..lines.len()).find(|&end| {
            let inner = lines[end].trim();
            inner.starts_with(fence) && inner.trim_start_matches('`').is_empty()
        });
        let Some(end) = close else { break };
        if let Some(name) = fence_name(info) {
            found.push((at, end, name.replace('\\', "/")));
        }
        at = end + 1;
    }
    found
}

/// The log as the model is sent it: when a later answer has a file of the same name, an older
/// answer's copy of that file is cut to one line, so the model revises its newest version and
/// the prompt does not carry every version. Tool calls and the newest copies are untouched.
#[must_use]
pub fn compact_history(log: &[crate::model::Message]) -> Vec<crate::model::Message> {
    use crate::model::Message;
    let mut newest: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (index, message) in log.iter().enumerate() {
        if let Message::Assistant { content, .. } = message {
            let lines: Vec<&str> = content.lines().collect();
            for (_, _, name) in named_fences(&lines) {
                newest.insert(name, index);
            }
        }
    }
    log.iter()
        .enumerate()
        .map(|(index, message)| match message {
            Message::Assistant { content, tool_calls } => {
                let lines: Vec<&str> = content.lines().collect();
                let older: Vec<(usize, usize, String)> = named_fences(&lines)
                    .into_iter()
                    .filter(|(_, _, name)| newest.get(name).is_some_and(|&last| last > index))
                    .collect();
                if older.is_empty() {
                    return message.clone();
                }
                let mut out: Vec<String> = Vec::with_capacity(lines.len());
                let mut at = 0;
                for (start, end, name) in older {
                    out.extend(lines[at..=start].iter().map(|line| (*line).to_owned()));
                    out.push(format!("[an older version of {name}; the newest is further on]"));
                    out.push(lines[end].to_owned());
                    at = end + 1;
                }
                out.extend(lines[at..].iter().map(|line| (*line).to_owned()));
                Message::Assistant {
                    content: out.join("\n"),
                    tool_calls: tool_calls.clone(),
                }
            }
            _ => message.clone(),
        })
        .collect()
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
    #[test]
    fn a_picture_file_is_named_from_its_prompt() {
        assert_eq!(file_stem("A red fox, at dawn!", "img_abc123def456"), "a-red-fox-at-dawn-def456");
        assert_eq!(file_stem("", "img_1"), "img1");
        assert_eq!(file_stem("***", ""), "picture");
    }

    #[test]
    fn older_versions_of_a_file_are_cut_to_one_line() {
        use crate::model::Message;
        let answer = |body: &str| Message::Assistant {
            content: format!("Here.\n```html title=\"index.html\"\n{body}\n```\nDone."),
            tool_calls: Vec::new(),
        };
        let log = vec![
            answer("<p>one</p>"),
            Message::User { content: "make it blue".to_owned() },
            answer("<p style=\"color:blue\">two</p>"),
        ];
        let sent = compact_history(&log);
        let first = sent[0].text();
        assert!(first.contains("[an older version of index.html"), "{first}");
        assert!(!first.contains("<p>one</p>"));
        assert!(first.ends_with("Done."));
        assert_eq!(sent[2], log[2]);
        // A log with one version is sent as it is.
        assert_eq!(compact_history(&log[..1]), log[..1].to_vec());
    }
}
