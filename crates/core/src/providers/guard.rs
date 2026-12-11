//! The privacy rule, enforced where a request would leave the machine. Only public X content,
//! web pages and images may go to a cloud provider. Chats, notes, the profile, the résumé and
//! the never-mention list stay on the local model.
//!
//! Two layers protect that. A [`Purpose`] is public or it is not, and a private task is never sent.
//! Inside a public task, prompt text that is private (the profile, what the user taught the
//! writer) is wrapped with [`private`]: the local model reads it, a cloud provider never sees it.
//! Last, text a cloud provider would receive is checked for secrets and never-mention terms.

use super::PrivacyConfig;
use crate::model::{Message, Purpose};
use crate::privacy::{self, NeverMention};

const OPEN: &str = "<<private>>";
const CLOSE: &str = "<</private>>";

/// Marks `text` as readable by the local model only.
#[must_use]
pub fn private(text: &str) -> String {
    [OPEN, text, CLOSE].concat()
}

/// `text` without the marked parts, as a cloud provider sees it. A part that is never closed
/// runs to the end, so a stray marker hides more rather than less.
#[must_use]
pub fn without_private(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(OPEN) {
        kept.push_str(&rest[..start]);
        rest = rest[start + OPEN.len()..]
            .split_once(CLOSE)
            .map_or("", |(_, after)| after);
    }
    kept.push_str(rest);
    kept
}

/// `text` with only the markers removed, as the local model sees it.
#[must_use]
pub fn unmarked(text: &str) -> String {
    text.replace(OPEN, "").replace(CLOSE, "")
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
    for_cloud_with(task, messages, never, PrivacyConfig::default())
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
    let visible = map_text(messages, without_private);
    for message in &visible {
        let text = message.text();
        if let Some(term) = never.find(text) {
            return Err(Refusal::NeverMention(term.to_owned()));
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

    fn job_data() -> PrivacyConfig {
        PrivacyConfig {
            job_data_to_cloud: true,
            ..PrivacyConfig::default()
        }
    }

    fn system(text: &str) -> Message {
        Message::System {
            content: text.to_owned(),
        }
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
            Purpose::Learn,
            Purpose::JobPrivate,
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
            Purpose::Embed,
        ] {
            assert!(for_cloud(task, &[system("a public post")], &never).is_ok());
        }
    }

    #[test]
    fn job_data_goes_to_the_cloud_only_with_the_named_exception_and_nothing_else_opens() {
        let never = NeverMention::new(["Acme Corp".to_owned()]);
        let form = [system("resume and form answers")];
        assert_eq!(
            for_cloud_with(Purpose::JobPrivate, &form, &never, PrivacyConfig::default()),
            Err(Refusal::PrivateTask(Purpose::JobPrivate))
        );
        assert!(for_cloud_with(Purpose::JobPrivate, &form, &never, job_data()).is_ok());
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn, Purpose::Other] {
            assert!(
                for_cloud_with(task, &form, &never, job_data()).is_err(),
                "{task:?}"
            );
        }
        let listed = [system("applying at acme corp")];
        assert!(for_cloud_with(Purpose::JobPrivate, &listed, &never, job_data()).is_err());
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
        assert!(text_for_cloud(Purpose::Embed, "acme corp", &never).is_err());
    }
}
