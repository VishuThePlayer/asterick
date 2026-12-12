//! `WhatsApp`'s own "Export chat" text file. Only the lines sent under his name are kept, each with the line of someone else's just before it.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use regex::Regex;

/// One message of a chat export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    pub sender: String,
    pub text: String,
}

/// What his lines in an export look like to the corpus.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Own {
    pub text: String,
    /// The message of someone else straight before it.
    pub answered: Option<String>,
}

/// `12/12/2026, 10:41 - ` (Android) and `[12/12/26, 10:41:32 PM] ` (iPhone).
static HEADER: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"^(?:\[\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4},?\s+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s?(?:[APap]\.?[Mm]\.?)?\]\s|\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4},?\s+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s?(?:[APap]\.?[Mm]\.?)?\s[-–]\s)(.*)$",
    )
    .ok()
});

const SKIPPED: [&str; 9] = [
    "<media omitted>",
    "image omitted",
    "video omitted",
    "sticker omitted",
    "audio omitted",
    "gif omitted",
    "document omitted",
    "this message was deleted",
    "you deleted this message",
];

fn unmark(line: &str) -> String {
    line.chars()
        .filter(|c| !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202f}' | '\u{feff}'))
        .collect::<String>()
        .replace('\u{a0}', " ")
}

/// Every message of the export, in order. Lines with no sender (the chat's system notices) and
/// media placeholders are left out; a line that continues the one before joins it.
#[must_use]
pub fn parse(export: &str) -> Vec<Message> {
    let mut messages: Vec<Message> = Vec::new();
    // Whether the last header line was a message that later lines may continue.
    let mut open = false;
    for raw in export.lines() {
        let line = unmark(raw);
        let body = HEADER
            .as_ref()
            .and_then(|header| header.captures(&line))
            .and_then(|found| found.get(1))
            .map(|body| body.as_str().to_owned());
        match body {
            Some(body) => match body.split_once(": ") {
                Some((sender, text)) => {
                    messages.push(Message {
                        sender: sender.trim().to_owned(),
                        text: text.trim().to_owned(),
                    });
                    open = true;
                }
                None => open = false,
            },
            None if open => {
                if let Some(last) = messages.last_mut() {
                    last.text.push('\n');
                    last.text.push_str(line.trim_end());
                }
            }
            None => {}
        }
    }
    for message in &mut messages {
        message.text = message.text.replace("<This message was edited>", "");
        message.text = message.text.trim().to_owned();
    }
    messages.retain(|message| {
        let lower = message.text.to_lowercase();
        !message.text.is_empty() && !SKIPPED.iter().any(|skip| lower == *skip)
    });
    messages
}

/// The names that sent messages, for picking his own.
#[must_use]
pub fn senders(export: &str) -> Vec<String> {
    parse(export)
        .into_iter()
        .map(|message| message.sender)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// Only the lines sent under `own_name`, each with the other person's line just before it.
#[must_use]
pub fn own_lines(export: &str, own_name: &str) -> Vec<Own> {
    let own_name = own_name.trim();
    let messages = parse(export);
    let mut lines = Vec::new();
    for (index, message) in messages.iter().enumerate() {
        if !message.sender.eq_ignore_ascii_case(own_name) {
            continue;
        }
        let answered = index
            .checked_sub(1)
            .and_then(|before| messages.get(before))
            .filter(|before| !before.sender.eq_ignore_ascii_case(own_name))
            .map(|before| before.text.clone());
        lines.push(Own {
            text: message.text.clone(),
            answered,
        });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANDROID: &str = "12/12/2026, 10:41 - Messages and calls are end-to-end encrypted.\n\
12/12/2026, 10:42 - Asha: are you coming tonight\n\
12/12/2026, 10:43 - Vitthal: yeah, after the build finishes\n\
and i need food\n\
12/12/2026, 10:44 - Vitthal: <Media omitted>\n\
12/12/2026, 10:45 - Asha: ok see you\n\
12/12/2026, 10:46 - Vitthal: haha cool\n";

    const IPHONE: &str = "\u{200e}[12/12/26, 10:41:32 PM] Asha: nice one\n\
[12/12/26, 10:42:01 PM] Vitthal: thanks, took a week\n";

    #[test]
    fn only_his_own_lines_are_kept_with_what_they_answered() {
        let own = own_lines(ANDROID, "Vitthal");
        let texts: Vec<&str> = own.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "yeah, after the build finishes\nand i need food",
                "haha cool"
            ]
        );
        assert_eq!(own[0].answered.as_deref(), Some("are you coming tonight"));
        // Nothing from the other person, the system notice or the media line.
        assert!(
            !texts
                .iter()
                .any(|t| t.contains("see you") || t.contains("encrypted"))
        );
        assert!(!texts.iter().any(|t| t.contains("omitted")));
    }

    #[test]
    fn the_format_comma_collects_reads_with_am_and_pm_and_two_digit_years() {
        let export = "12/12/26, 9:05 am - Asha: did the deploy go out\n\
12/12/26, 9:06 am - Vitthal Bissa: yes, 5 min ago\n\
12/12/26, 11:41 pm - Vitthal Bissa: night\n";
        let own = own_lines(export, "Vitthal Bissa");
        assert_eq!(own.len(), 2);
        assert_eq!(own[0].answered.as_deref(), Some("did the deploy go out"));
        assert_eq!(own[1].answered, None);
    }

    #[test]
    fn the_iphone_format_reads_the_same_way() {
        let own = own_lines(IPHONE, "vitthal");
        assert_eq!(own.len(), 1);
        assert_eq!(own[0].text, "thanks, took a week");
        assert_eq!(own[0].answered.as_deref(), Some("nice one"));
    }

    #[test]
    fn senders_are_listed_so_he_can_pick_his_name() {
        assert_eq!(senders(ANDROID), ["Asha", "Vitthal"]);
    }
}
