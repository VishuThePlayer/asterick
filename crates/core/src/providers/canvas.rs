//! A Gemini Canvas artifact, as Comma returns it inside a web chat's answer: a note line
//! (`> Made in Gemini Canvas ("title"): ...`) and one fence per file, labelled
//! `<language> file="<path>"`. Read back into files for the artifact card and Save to folder.

use serde::Serialize;

/// The note Comma writes above a Canvas's files.
const NOTE: &str = "> Made in Gemini Canvas";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CanvasFile {
    pub path: String,
    pub language: String,
    pub code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Canvas {
    pub title: String,
    pub files: Vec<CanvasFile>,
    /// Only the part of the code in view could be read from the page.
    pub partial: bool,
}

/// `(fence, language, path)` of a line opening a Canvas file block.
fn opening(line: &str) -> Option<(&str, &str, &str)> {
    let ticks = line.len() - line.trim_start_matches('`').len();
    if ticks < 3 {
        return None;
    }
    let (fence, label) = line.split_at(ticks);
    let (language, rest) = label.split_once(' ')?;
    let path = rest.trim().strip_prefix("file=\"")?.strip_suffix('"')?;
    (!path.is_empty()).then_some((fence, language, path))
}

/// The Canvas in a reply, when Comma put one there.
#[must_use]
pub fn parse(text: &str) -> Option<Canvas> {
    let start = text.find(NOTE)?;
    let rest = &text[start..];
    let note = rest.lines().next().unwrap_or_default();
    let title = note
        .split_once("(\"")
        .and_then(|(_, after)| after.split_once("\")"))
        .map(|(title, _)| title.to_owned())
        .unwrap_or_default();
    let partial = note.contains("Only the part of the code in view could be read");
    let mut files = Vec::new();
    let mut lines = rest.lines().skip(1);
    while let Some(line) = lines.next() {
        let Some((fence, language, path)) = opening(line) else {
            continue;
        };
        let mut code = Vec::new();
        for inner in lines.by_ref() {
            if inner.trim_end() == fence {
                break;
            }
            code.push(inner);
        }
        files.push(CanvasFile {
            path: path.to_owned(),
            language: language.to_owned(),
            code: code.join("\n"),
        });
    }
    Some(Canvas {
        title,
        files,
        partial,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_files_comma_returns_are_read_back() {
        let text = "I made it.\n\n> Made in Gemini Canvas (\"Hello World\"): shown here, nothing was saved to your PC.\n\n\
                    ```jsx file=\"HelloAnimated.jsx\"\nconst a = `x`;\nexport default a;\n```\n\n\
                    ````markdown file=\"notes.md\"\nhas ``` inside\n````";
        let canvas = parse(text).unwrap();
        assert_eq!(canvas.title, "Hello World");
        assert!(!canvas.partial);
        assert_eq!(
            canvas.files,
            [
                CanvasFile {
                    path: "HelloAnimated.jsx".into(),
                    language: "jsx".into(),
                    code: "const a = `x`;\nexport default a;".into(),
                },
                CanvasFile {
                    path: "notes.md".into(),
                    language: "markdown".into(),
                    code: "has ``` inside".into(),
                },
            ]
        );
    }

    #[test]
    fn a_partial_or_unreadable_canvas_says_so_and_plain_code_is_no_canvas() {
        let partial = parse("> Made in Gemini Canvas (\"T\"): shown here, nothing was saved to your PC. Only the part of the code in view could be read.\n\n```js file=\"a.js\"\nx\n```").unwrap();
        assert!(partial.partial);
        let empty = parse("> Made in Gemini Canvas (\"T\"), but its content could not be read from the page. Nothing was saved to your PC.").unwrap();
        assert_eq!(empty.files, []);
        assert_eq!(parse("```jsx file=\"a.jsx\"\nx\n```"), None);
        // A plain fence after the note is not a Canvas file.
        let plain = parse("> Made in Gemini Canvas: x\n\n```js\nx\n```").unwrap();
        assert_eq!(plain.files, []);
    }
}
