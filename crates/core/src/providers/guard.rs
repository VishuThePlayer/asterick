//! The privacy rule, enforced where a request would leave the machine. Only public X content,
//! web pages and images may go to a cloud provider. Chats, notes, the profile, the résumé and
//! the never-mention list stay on the local model.
//!
//! Two layers protect that. A [`Purpose`] is public or it is not, and a private task is never sent.
//! Inside a public task, prompt text that is private (the profile) is wrapped with [`private`]:
//! the local model reads it, a cloud provider never sees it. What he taught the writer is wrapped
//! with [`learned`] and leaves only while `learning_to_cloud` is on.
//! Last, text a cloud provider would receive is checked for secrets and never-mention terms.

use super::PrivacyConfig;
use crate::model::{Message, Purpose};
use crate::privacy::{self, NeverMention};

const OPEN: &str = "<<private>>";
const CLOSE: &str = "<</private>>";
const LEARNED_OPEN: &str = "<<learned>>";
const LEARNED_CLOSE: &str = "<</learned>>";

/// Marks `text` as readable by the local model only.
#[must_use]
pub fn private(text: &str) -> String {
    [OPEN, text, CLOSE].concat()
}

/// Marks `text` as what he taught the writer: his decisions on drafts, turned into rules and
/// examples. A cloud provider reads it only while `learning_to_cloud` is on, the same switch that
/// lets the learning itself run there; otherwise it stays with the local model like the profile.
#[must_use]
pub fn learned(text: &str) -> String {
    [LEARNED_OPEN, text, LEARNED_CLOSE].concat()
}

/// `text` without the parts between `open` and `close`. A part that is never closed runs to the
/// end, so a stray marker hides more rather than less.
fn without(text: &str, open: &str, close: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(open) {
        kept.push_str(&rest[..start]);
        rest = rest[start + open.len()..]
            .split_once(close)
            .map_or("", |(_, after)| after);
    }
    kept.push_str(rest);
    kept
}

/// `text` without anything marked, private or learned: what a cloud provider sees when nothing
/// he taught may leave the machine.
#[must_use]
pub fn without_private(text: &str) -> String {
    without(&without(text, OPEN, CLOSE), LEARNED_OPEN, LEARNED_CLOSE)
}

/// `text` with only the markers removed, as the local model sees it.
#[must_use]
pub fn unmarked(text: &str) -> String {
    [OPEN, CLOSE, LEARNED_OPEN, LEARNED_CLOSE]
        .iter()
        .fold(text.to_owned(), |text, marker| text.replace(marker, ""))
}

/// `text` as a cloud provider may see it: the private parts gone, and what he taught the writer
/// kept only when learning may leave the machine.
fn cloud_text(text: &str, privacy: PrivacyConfig) -> String {
    if privacy.learning_to_cloud {
        without(text, OPEN, CLOSE)
            .replace(LEARNED_OPEN, "")
            .replace(LEARNED_CLOSE, "")
    } else {
        without_private(text)
    }
}

fn map_text(messages: &[Message], change: impl Fn(&str) -> String) -> Vec<Message> {
    messages
        .iter()
        .map(|message| match message {
            Message::System { content } => Message::System {
                content: change(content),
            },
            Message::User { content } => Message::User {
                content: change(content),
            },
            Message::Assistant {
                content,
                tool_calls,
            } => Message::Assistant {
                content: change(content),
                tool_calls: tool_calls.clone(),
            },
            Message::Tool {
                tool_call_id,
                content,
                sources,
            } => Message::Tool {
                tool_call_id: tool_call_id.clone(),
                content: change(content),
                sources: sources.clone(),
            },
        })
        .collect()
}

/// What the local model is sent.
#[must_use]
pub fn for_local(messages: &[Message]) -> Vec<Message> {
    map_text(messages, unmarked)
}

/// Why a request may not go to a cloud provider.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Refusal {
    #[error("{0:?} work is private and stays on the local model")]
    PrivateTask(Purpose),
    #[error("it mentions \"{0}\", which is on the never-mention list")]
    NeverMention(String),
    #[error("it contains {0}")]
    Secret(&'static str),
}

/// What a cloud provider may be sent for `task`, or why nothing may.
pub fn for_cloud(
    task: Purpose,
    messages: &[Message],
    never: &NeverMention,
) -> Result<Vec<Message>, Refusal> {
    for_cloud_with(task, messages, never, PrivacyConfig::NONE)
}

/// The same, where the user has (or has not) allowed job-application data to go to the cloud.
/// Nothing else changes: the never-mention list and the secret checks still apply.
pub fn for_cloud_with(
    task: Purpose,
    messages: &[Message],
    never: &NeverMention,
    privacy: PrivacyConfig,
) -> Result<Vec<Message>, Refusal> {
    if !task.may_leave(privacy) {
        return Err(Refusal::PrivateTask(task));
    }
    // His own chat with a cloud model he picked: his paths, addresses and links may go, since
    // file tools need them; secrets are cut out rather than refusing (one pasted key or one
    // file read would otherwise break every later turn of the chat).
    let chat = task == Purpose::Chat;
    let visible = map_text(messages, |text| {
        let text = cloud_text(text, privacy);
        if chat {
            privacy::scrub_secrets(&text)
        } else {
            text
        }
    });
    for message in &visible {
        let text = message.text();
        if let Some(term) = never.find(text) {
            return Err(Refusal::NeverMention(term.to_owned()));
        }
        if chat {
            continue;
        }
        if let Some(what) = privacy::leak(text) {
            return Err(Refusal::Secret(what));
        }
    }
    Ok(visible)
}

/// The same check for one piece of text, for the calls that carry no chat messages.
pub fn text_for_cloud(task: Purpose, text: &str, never: &NeverMention) -> Result<(), Refusal> {
    for_cloud(
        task,
        &[Message::User {
            content: text.to_owned(),
        }],
        never,
    )
    .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn system(text: &str) -> Message {
        Message::System {
            content: text.to_owned(),
        }
    }

    #[test]
    fn his_own_chat_may_carry_paths_but_never_secrets() {
        let never = NeverMention::default();
        let asked = Message::User {
            content: r"Read C:\coding\asterick\data\asterick.sqlite, key sk-abcdefghijklmnopqrstuv"
                .to_owned(),
        };
        let chat = PrivacyConfig {
            chat_to_cloud: true,
            ..PrivacyConfig::NONE
        };
        let sent =
            for_cloud_with(Purpose::Chat, std::slice::from_ref(&asked), &never, chat).unwrap();
        assert!(
            sent[0]
                .text()
                .contains(r"C:\coding\asterick\data\asterick.sqlite")
        );
        assert!(!sent[0].text().contains("sk-abcdef"));
        assert!(sent[0].text().contains(privacy::REMOVED));
        assert!(matches!(
            for_cloud(Purpose::Reply, &[asked], &never),
            Err(Refusal::Secret(_))
        ));
    }

    #[test]
    fn marked_text_is_cut_for_the_cloud_and_kept_for_the_local_model() {
        let prompt = format!("Write.\n{}\nAbout the post.", private("He lives in Pune."));
        assert_eq!(without_private(&prompt), "Write.\n\nAbout the post.");
        assert_eq!(
            unmarked(&prompt),
            "Write.\nHe lives in Pune.\nAbout the post."
        );
        let local = for_local(&[system(&prompt)]);
        assert!(local[0].text().contains("He lives in Pune."));
        assert!(!local[0].text().contains("private"));
    }

    #[test]
    fn what_he_taught_the_writer_leaves_only_when_learning_may() {
        let never = NeverMention::default();
        let prompt = format!(
            "Write.{}{}",
            private("He lives in Pune."),
            learned("He rejects contrast drafts.")
        );
        let home = for_cloud(Purpose::Reply, &[system(&prompt)], &never).unwrap();
        assert_eq!(home[0].text(), "Write.");
        let open = PrivacyConfig {
            learning_to_cloud: true,
            ..PrivacyConfig::NONE
        };
        let cloud = for_cloud_with(Purpose::Reply, &[system(&prompt)], &never, open).unwrap();
        // The rules go; the profile never does.
        assert_eq!(cloud[0].text(), "Write.He rejects contrast drafts.");
        assert_eq!(
            for_local(&[system(&prompt)])[0].text(),
            "Write.He lives in Pune.He rejects contrast drafts."
        );
    }

    #[test]
    fn a_marker_that_is_never_closed_hides_everything_after_it() {
        assert_eq!(without_private("a <<private>>b c"), "a ");
        assert_eq!(without_private("a <<private>>b<</private>> c"), "a  c");
        assert_eq!(
            without_private("two <<private>>x<</private>> <<private>>y<</private>>!"),
            "two  !"
        );
    }

    #[test]
    fn private_tasks_never_go_to_a_cloud_provider() {
        let never = NeverMention::default();
        for task in [
            Purpose::Chat,
            Purpose::Post,
            Purpose::ShipLog,
            Purpose::Learn,
            Purpose::Other,
        ] {
            let refused = for_cloud(task, &[system("a public post")], &never);
            assert_eq!(refused, Err(Refusal::PrivateTask(task)), "{task:?}");
        }
        for task in [
            Purpose::Study,
            Purpose::Reply,
            Purpose::Quote,
            Purpose::Vision,
            Purpose::Check,
            Purpose::Judge,
        ] {
            assert!(for_cloud(task, &[system("a public post")], &never).is_ok());
        }
    }

    #[test]
    fn posts_and_learning_go_to_the_cloud_only_with_their_named_exception() {
        let never = NeverMention::new(["Acme Corp".to_owned()]);
        let draft = [system("a public news story")];
        for task in [Purpose::Post, Purpose::Learn] {
            assert_eq!(
                for_cloud_with(task, &draft, &never, PrivacyConfig::NONE),
                Err(Refusal::PrivateTask(task))
            );
        }
        let open = PrivacyConfig {
            posts_to_cloud: true,
            learning_to_cloud: true,
            chat_to_cloud: false,
        };
        for task in [Purpose::Post, Purpose::Learn] {
            assert!(
                for_cloud_with(task, &draft, &never, open).is_ok(),
                "{task:?}"
            );
        }
        for task in [Purpose::Chat, Purpose::Other] {
            assert!(
                for_cloud_with(task, &draft, &never, open).is_err(),
                "{task:?}"
            );
        }
        let listed = [system("a story about acme corp")];
        assert!(for_cloud_with(Purpose::Post, &listed, &never, open).is_err());
    }

    #[test]
    fn the_profile_is_not_sent_even_inside_a_public_task() {
        let prompt = format!("Write a quote.\n{}", private("Works at a small startup."));
        let sent = for_cloud(Purpose::Quote, &[system(&prompt)], &NeverMention::default()).unwrap();
        assert!(!sent[0].text().contains("startup"));
        assert!(sent[0].text().contains("Write a quote."));
    }

    #[test]
    fn never_mention_terms_and_secrets_keep_a_public_task_at_home() {
        let never = NeverMention::new(["Acme Corp".to_owned()]);
        let post = [Message::User {
            content: "acme corp just shipped it".to_owned(),
        }];
        assert!(matches!(
            for_cloud(Purpose::Reply, &post, &never),
            Err(Refusal::NeverMention(term)) if term == "Acme Corp"
        ));
        let leaked = [Message::User {
            content: "mail me at someone@example.com".to_owned(),
        }];
        assert!(matches!(
            for_cloud(Purpose::Reply, &leaked, &never),
            Err(Refusal::Secret(_))
        ));
        // Marked text is not sent, so a term inside it is not a reason to refuse.
        let marked = [system(&private("Acme Corp"))];
        assert!(for_cloud(Purpose::Reply, &marked, &never).is_ok());
        assert!(text_for_cloud(Purpose::Reply, "acme corp", &never).is_err());
    }
}
