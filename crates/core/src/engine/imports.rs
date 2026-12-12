//! Reading the official exports he drops in the imports folder: `WhatsApp`'s "Export chat" text
//! files, the X account archive (`tweets.js`, `direct-messages.js`, `account.js`) and `LinkedIn`'s
//! "Get a copy of your data" `messages.csv`, each loose or inside a zip. Only lines he sent are
//! taken, each with the short line of someone else's he answered. Parsing is pure; the folder scan
//! at the bottom stores the lines through [`Store::add_voice_lines`], which applies the filters.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::Path;

use serde_json::Value;

use super::corpus::CONTEXT_CHARS;
use super::whatsapp;
use crate::store::{Store, StoreError};

/// A zip entry or file larger than this is ignored (media inside an archive, mostly).
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;

/// A line he sent, with what he answered.
pub type Line = (String, Option<String>);

/// What a file is, by its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Whatsapp,
    XAccount,
    XTweets,
    XDms,
    LinkedIn,
}

#[must_use]
pub fn kind_of(name: &str) -> Option<Kind> {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name)
        .to_lowercase();
    let script = Path::new(&base)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("js"));
    if Path::new(&base)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("txt"))
    {
        Some(Kind::Whatsapp)
    } else if base == "account.js" {
        Some(Kind::XAccount)
    } else if base.starts_with("direct-message") && script {
        Some(Kind::XDms)
    } else if base.starts_with("tweet") && script && !base.contains("headers") {
        Some(Kind::XTweets)
    } else if base == "messages.csv" {
        Some(Kind::LinkedIn)
    } else {
        None
    }
}

fn clip(text: &str) -> String {
    text.chars().take(CONTEXT_CHARS).collect()
}

/// The JSON array of an X archive file: `window.YTD.tweets.part0 = [ ... ]`.
fn archive_json(text: &str) -> Option<Value> {
    let start = text.find('[')?;
    serde_json::from_str(text.get(start..)?.trim().trim_end_matches(';')).ok()
}

/// His account id, from `account.js`.
#[must_use]
pub fn x_account_id(account_js: &str) -> Option<String> {
    archive_json(account_js)?
        .as_array()?
        .iter()
        .find_map(|item| {
            item.pointer("/account/accountId")?
                .as_str()
                .map(str::to_owned)
        })
}

/// His posts and replies from `tweets.js`: (is a reply, text). Retweets are not his words.
#[must_use]
pub fn x_tweets(tweets_js: &str) -> Vec<(bool, String)> {
    let Some(Value::Array(items)) = archive_json(tweets_js) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let tweet = item.get("tweet")?;
            let text = tweet
                .get("full_text")
                .or_else(|| tweet.get("text"))?
                .as_str()?;
            if text.starts_with("RT @") {
                return None;
            }
            let reply = tweet
                .get("in_reply_to_status_id_str")
                .is_some_and(|id| id.as_str().is_some_and(|id| !id.is_empty()));
            // A reply starts with the handles it answers, which are not his words.
            let mut words = text.split_whitespace().peekable();
            if reply {
                while words.peek().is_some_and(|word| word.starts_with('@')) {
                    words.next();
                }
            }
            Some((reply, words.collect::<Vec<_>>().join(" ")))
        })
        .collect()
}

/// His direct messages from `direct-messages.js`: those sent by `account_id`.
#[must_use]
pub fn x_dms(dm_js: &str, account_id: &str) -> Vec<Line> {
    let Some(Value::Array(conversations)) = archive_json(dm_js) else {
        return Vec::new();
    };
    let mut lines = Vec::new();
    for conversation in &conversations {
        let Some(messages) = conversation
            .pointer("/dmConversation/messages")
            .and_then(Value::as_array)
        else {
            continue;
        };
        let mut sent: Vec<(&str, &str, &str)> = messages
            .iter()
            .filter_map(|message| {
                let create = message.get("messageCreate")?;
                Some((
                    create.get("createdAt")?.as_str()?,
                    create.get("senderId")?.as_str()?,
                    create.get("text")?.as_str()?,
                ))
            })
            .collect();
        sent.sort_by_key(|(at, ..)| *at);
        for (index, (_, sender, text)) in sent.iter().enumerate() {
            if *sender != account_id {
                continue;
            }
            let answered = index
                .checked_sub(1)
                .and_then(|before| sent.get(before))
                .filter(|(_, other, _)| *other != account_id)
                .map(|(_, _, text)| clip(text));
            lines.push(((*text).to_owned(), answered));
        }
    }
    lines
}

/// Rows of a CSV file, with quotes, doubled quotes and line breaks inside fields.
#[must_use]
pub fn csv_rows(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    while let Some(c) = chars.next() {
        match (c, quoted) {
            ('"', true) if chars.peek() == Some(&'"') => {
                field.push('"');
                chars.next();
            }
            ('"', _) => quoted = !quoted,
            (',', false) => row.push(std::mem::take(&mut field)),
            ('\r', false) => {}
            ('\n', false) => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            (c, _) => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows.retain(|row| row.iter().any(|field| !field.trim().is_empty()));
    rows
}

/// A `LinkedIn` message as the `CSV` holds it.
struct Mail {
    conversation: String,
    from: String,
    date: String,
    content: String,
}

fn mails(csv: &str) -> Vec<Mail> {
    let rows = csv_rows(csv);
    let Some((header, body)) = rows.split_first() else {
        return Vec::new();
    };
    let column = |name: &str| {
        header
            .iter()
            .position(|h| h.trim().eq_ignore_ascii_case(name))
    };
    let (Some(from), Some(content)) = (column("FROM"), column("CONTENT")) else {
        return Vec::new();
    };
    let (conversation, date) = (column("CONVERSATION ID"), column("DATE"));
    body.iter()
        .map(|row| {
            let get = |at: Option<usize>| {
                at.and_then(|at| row.get(at))
                    .map(|field| field.trim().to_owned())
                    .unwrap_or_default()
            };
            Mail {
                conversation: get(conversation),
                from: get(Some(from)),
                date: get(date),
                content: get(Some(content)),
            }
        })
        .filter(|mail| !mail.content.is_empty())
        .collect()
}

/// The name that sends most of the messages in `messages.csv`: his, since he is in all of them.
#[must_use]
pub fn linkedin_own_name(csv: &str) -> Option<String> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for mail in mails(csv) {
        *counts.entry(mail.from).or_default() += 1;
    }
    counts
        .into_iter()
        .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
        .map(|(name, _)| name)
        .filter(|name| !name.is_empty())
}

/// His rows of `messages.csv` (where FROM is `own_name`), with the message before each.
#[must_use]
pub fn linkedin_lines(csv: &str, own_name: &str) -> Vec<Line> {
    let mut by_conversation: BTreeMap<String, Vec<Mail>> = BTreeMap::new();
    for mail in mails(csv) {
        by_conversation
            .entry(mail.conversation.clone())
            .or_default()
            .push(mail);
    }
    let mut lines = Vec::new();
    for mut conversation in by_conversation.into_values() {
        conversation.sort_by(|a, b| a.date.cmp(&b.date));
        for (index, mail) in conversation.iter().enumerate() {
            if !mail.from.eq_ignore_ascii_case(own_name.trim()) {
                continue;
            }
            let answered = index
                .checked_sub(1)
                .and_then(|before| conversation.get(before))
                .filter(|before| !before.from.eq_ignore_ascii_case(own_name.trim()))
                .map(|before| clip(&before.content));
            lines.push((mail.content.clone(), answered));
        }
    }
    lines
}

/// His name in `WhatsApp` exports: the sender who is in the most chats, then the one with the most
/// messages. `None` when two names tie (one chat alone cannot say which side he is).
#[must_use]
pub fn whatsapp_own_name(exports: &[&str]) -> Option<String> {
    let mut chats: HashMap<String, (usize, usize)> = HashMap::new();
    for export in exports {
        let messages = whatsapp::parse(export);
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for message in &messages {
            *seen.entry(&message.sender).or_default() += 1;
        }
        for (sender, count) in seen {
            let entry = chats.entry(sender.to_owned()).or_default();
            entry.0 += 1;
            entry.1 += count;
        }
    }
    let mut ranked: Vec<(String, (usize, usize))> = chats.into_iter().collect();
    ranked.sort_by(|a, b| b.1.0.cmp(&a.1.0).then(b.1.1.cmp(&a.1.1)));
    match ranked.as_slice() {
        [only] => Some(only.0.clone()),
        [first, second, ..] if first.1.0 > second.1.0 => Some(first.0.clone()),
        _ => None,
    }
}

/// The text files of a file or a zip: (name, contents) of every entry that is a known kind.
fn entries(path: &Path) -> Vec<(String, String)> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let Ok(file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    if !name.to_lowercase().ends_with(".zip") {
        let mut text = String::new();
        let read = file.take(MAX_FILE_BYTES).read_to_string(&mut text);
        return if kind_of(&name).is_some() && read.is_ok() {
            vec![(name, text)]
        } else {
            Vec::new()
        };
    }
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for index in 0..archive.len() {
        let Ok(entry) = archive.by_index(index) else {
            continue;
        };
        let entry_name = entry.name().to_owned();
        if entry.is_dir() || entry.size() > MAX_FILE_BYTES || kind_of(&entry_name).is_none() {
            continue;
        }
        let mut text = String::new();
        if entry.take(MAX_FILE_BYTES).read_to_string(&mut text).is_ok() {
            found.push((entry_name, text));
        }
    }
    found
}

/// What one scan of the folder did.
#[derive(Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Scanned {
    pub files: usize,
    pub added: usize,
    /// Something is waiting for him: his name in a `WhatsApp` file or his account id for chats.
    pub waiting: Vec<String>,
}

fn file_key(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    Some(format!(
        "{}|{}|{modified}",
        path.file_name()?.to_string_lossy(),
        meta.len()
    ))
}

/// A file not read before: its key and the known files inside it.
type Fresh = (String, Vec<(String, String)>);

/// The files of `dir` that have not been imported, opened.
async fn new_files(store: &Store, dir: &Path) -> Result<Vec<Fresh>, StoreError> {
    let Ok(listing) = std::fs::read_dir(dir) else {
        return Ok(Vec::new());
    };
    let paths: Vec<_> = listing
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .collect();
    let mut fresh = Vec::new();
    for path in paths {
        let Some(key) = file_key(&path) else { continue };
        if !store.import_is_new(key.clone()).await? {
            continue;
        }
        let files = tokio::task::spawn_blocking(move || entries(&path))
            .await
            .unwrap_or_default();
        fresh.push((key, files));
    }
    Ok(fresh)
}

/// What one file holds, by source. `Err` says what he has to tell Asterick first.
fn lines_of(
    kind: Kind,
    text: &str,
    names: &Names,
) -> Result<Vec<(&'static str, Vec<Line>)>, String> {
    match kind {
        Kind::Whatsapp => match &names.whatsapp {
            Some(own) => Ok(vec![("whatsapp", export_lines(text, own))]),
            None => Err(format!(
                "WhatsApp: pick your name ({})",
                whatsapp::senders(text).join(", ")
            )),
        },
        Kind::XTweets => {
            let (replies, posts): (Vec<_>, Vec<_>) =
                x_tweets(text).into_iter().partition(|(reply, _)| *reply);
            let lines =
                |tweets: Vec<(bool, String)>| tweets.into_iter().map(|(_, t)| (t, None)).collect();
            Ok(vec![("x_post", lines(posts)), ("x_reply", lines(replies))])
        }
        Kind::XDms => match &names.x_account {
            Some(id) => Ok(vec![("x_dm", x_dms(text, id))]),
            None => Err("X chats: his account id is unknown; account.js is missing".to_owned()),
        },
        Kind::LinkedIn => {
            let own = names.linkedin.clone().or_else(|| linkedin_own_name(text));
            Ok(own.map_or_else(Vec::new, |own| {
                vec![("linkedin", linkedin_lines(text, &own))]
            }))
        }
        Kind::XAccount => Ok(Vec::new()),
    }
}

/// The names the files are read under.
struct Names {
    whatsapp: Option<String>,
    x_account: Option<String>,
    linkedin: Option<String>,
}

/// Imports every file in `dir` that has not been imported. Safe to run again: a file is
/// remembered by name, size and time, and a line already stored is never stored twice.
pub async fn scan(store: &Store, dir: &Path) -> Result<Scanned, StoreError> {
    let mut scanned = Scanned::default();
    let fresh = new_files(store, dir).await?;
    if fresh.is_empty() {
        return Ok(scanned);
    }
    let never = store.never_mention().await?;
    let of_kind = |kind: Kind| {
        fresh
            .iter()
            .flat_map(|(_, files)| files)
            .filter(move |(name, _)| kind_of(name) == Some(kind))
            .map(|(_, text)| text.as_str())
    };

    // His WhatsApp name: the one he picked, or the sender in the most chats.
    let mut names = Names {
        whatsapp: store.voice_name("whatsapp").await?,
        x_account: store.voice_name("x_dm").await?,
        linkedin: store.voice_name("linkedin").await?,
    };
    if names.whatsapp.is_none() {
        let exports: Vec<&str> = of_kind(Kind::Whatsapp).collect();
        names.whatsapp = whatsapp_own_name(&exports);
        if let Some(name) = &names.whatsapp {
            store
                .set_voice_name("whatsapp".into(), name.clone())
                .await?;
        }
    }
    if let Some(id) = of_kind(Kind::XAccount).find_map(x_account_id) {
        store.set_voice_name("x_dm".into(), id.clone()).await?;
        names.x_account = Some(id);
    }
    if names.linkedin.is_none() {
        names.linkedin = of_kind(Kind::LinkedIn).find_map(linkedin_own_name);
        if let Some(name) = &names.linkedin {
            store
                .set_voice_name("linkedin".into(), name.clone())
                .await?;
        }
    }

    for (key, files) in &fresh {
        let mut added = 0;
        let mut waiting = false;
        for (name, text) in files {
            let Some(kind) = kind_of(name) else { continue };
            let batches = match lines_of(kind, text, &names) {
                Ok(batches) => batches,
                Err(why) => {
                    waiting = true;
                    scanned.waiting.push(why);
                    continue;
                }
            };
            for (source, lines) in batches {
                if lines.is_empty() || !store.voice_source_on(source).await? {
                    continue;
                }
                let note = format!("imported {name}");
                added += store
                    .add_voice_lines(source.to_owned(), lines, never.clone(), note)
                    .await?
                    .added;
            }
        }
        scanned.files += 1;
        scanned.added += added;
        // A file that waits for his name is read again once he gives it.
        if !waiting {
            store
                .import_done(key.clone(), i64::try_from(added).unwrap_or(0))
                .await?;
        }
    }
    Ok(scanned)
}

/// Lines from a `WhatsApp` export: only those sent under `own_name`.
#[must_use]
pub fn export_lines(export: &str, own_name: &str) -> Vec<Line> {
    whatsapp::own_lines(export, own_name)
        .into_iter()
        .map(|line| (line.text, line.answered.map(|text| clip(&text))))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = r#"window.YTD.account.part0 = [ { "account": { "accountId": "111", "username": "demo_user" } } ]"#;
    const TWEETS: &str = r#"window.YTD.tweets.part0 = [
      { "tweet": { "id_str": "1", "full_text": "shipped the importer today", "created_at": "x" } },
      { "tweet": { "id_str": "2", "full_text": "@sam @lee yeah the borrow checker hates me", "in_reply_to_status_id_str": "9" } },
      { "tweet": { "id_str": "3", "full_text": "RT @someone: not mine" } }
    ]"#;
    const DMS: &str = r#"window.YTD.direct_messages.part0 = [
      { "dmConversation": { "conversationId": "111-222", "messages": [
        { "messageCreate": { "id": "3", "senderId": "111", "text": "nice, i will look tonight", "createdAt": "2026-12-12T10:02:00.000Z" } },
        { "messageCreate": { "id": "2", "senderId": "222", "text": "did you see the new build", "createdAt": "2026-12-12T10:01:00.000Z" } },
        { "messageCreate": { "id": "1", "senderId": "222", "text": "hey", "createdAt": "2026-12-12T10:00:00.000Z" } },
        { "joinConversation": { "initiatingUserId": "222" } }
      ] } }
    ]"#;
    const LINKEDIN: &str = "CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,DATE,SUBJECT,CONTENT,FOLDER\r\n\
c1,,Recruiter Rita,https://x/r,2026-12-01 09:00:00 UTC,,Are you open to roles?,INBOX\r\n\
c1,,Demo Person,https://x/d,2026-12-01 09:05:00 UTC,,\"Yes, \"\"Rust\"\" mostly,\nremote preferred\",SENT\r\n\
c2,,Demo Person,https://x/d,2026-12-02 09:05:00 UTC,,thanks for connecting,SENT\r\n\
c3,,Other Oli,https://x/o,2026-12-03 09:05:00 UTC,,my own message to nobody,INBOX\r\n";

    #[test]
    fn x_archive_files_are_read_for_his_account_only() {
        assert_eq!(x_account_id(ACCOUNT).as_deref(), Some("111"));
        let tweets = x_tweets(TWEETS);
        assert_eq!(
            tweets,
            [
                (false, "shipped the importer today".to_owned()),
                (true, "yeah the borrow checker hates me".to_owned())
            ]
        );
        let dms = x_dms(DMS, "111");
        assert_eq!(
            dms,
            [(
                "nice, i will look tonight".to_owned(),
                Some("did you see the new build".to_owned())
            )]
        );
        // Another account's id keeps only that account's lines: never his.
        assert_eq!(x_dms(DMS, "222").len(), 2);
    }

    #[test]
    fn linkedin_keeps_rows_from_him_with_quoted_fields_intact() {
        assert_eq!(linkedin_own_name(LINKEDIN).as_deref(), Some("Demo Person"));
        let lines = linkedin_lines(LINKEDIN, "Demo Person");
        assert_eq!(lines.len(), 2);
        assert!(
            lines
                .iter()
                .any(|(text, answered)| text.contains("\"Rust\" mostly,\nremote")
                    && answered.as_deref() == Some("Are you open to roles?"))
        );
        assert!(
            !lines
                .iter()
                .any(|(text, _)| text.contains("my own message"))
        );
    }

    #[test]
    fn his_whatsapp_name_is_the_sender_in_the_most_chats() {
        let a = "12/12/2026, 10:42 - Asha: hi\n12/12/2026, 10:43 - Vitthal: hey\n";
        let b = "12/12/2026, 11:42 - Ben: yo\n12/12/2026, 11:43 - Vitthal: sup\n";
        assert_eq!(whatsapp_own_name(&[a, b]).as_deref(), Some("Vitthal"));
        // One chat cannot say which side he is.
        assert_eq!(whatsapp_own_name(&[a]), None);
    }

    #[test]
    fn files_are_told_apart_by_name() {
        assert_eq!(kind_of("data/tweets-part1.js"), Some(Kind::XTweets));
        assert_eq!(kind_of("data/direct-messages-group.js"), Some(Kind::XDms));
        assert_eq!(
            kind_of("Basic_LinkedInDataExport/messages.csv"),
            Some(Kind::LinkedIn)
        );
        assert_eq!(kind_of("WhatsApp Chat with Asha.txt"), Some(Kind::Whatsapp));
        assert_eq!(kind_of("data/like.js"), None);
    }

    #[tokio::test]
    async fn a_folder_with_a_zip_and_a_text_file_is_imported_once() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!("asterick-imports-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut zip = zip::ZipWriter::new(std::fs::File::create(dir.join("archive.zip")).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, text) in [
            ("data/account.js", ACCOUNT),
            ("data/direct-messages.js", DMS),
            ("data/tweets.js", TWEETS),
            ("data/like.js", "ignored"),
        ] {
            zip.start_file(name, options).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        std::fs::write(dir.join("messages.csv"), LINKEDIN).unwrap();
        std::fs::write(
            dir.join("WhatsApp Chat with Asha.txt"),
            "12/12/2026, 10:42 - Asha: hi\n12/12/2026, 10:43 - Vitthal: hey there\n",
        )
        .unwrap();

        let store = Store::open_in_memory().unwrap();
        let first = scan(&store, &dir).await.unwrap();
        // The WhatsApp chat alone cannot say who he is; the rest is in.
        assert_eq!(first.waiting.len(), 1, "{first:?}");
        let panel = store.voice_panel().await.unwrap();
        let lines = |source: &str| {
            panel
                .sources
                .iter()
                .find(|s| s.source == source)
                .unwrap()
                .lines
        };
        assert_eq!(
            (
                lines("x_post"),
                lines("x_reply"),
                lines("x_dm"),
                lines("linkedin")
            ),
            (1, 1, 1, 2)
        );
        assert_eq!(lines("whatsapp"), 0);

        // He picks his name once; the file waiting is read, the others are not read again.
        store
            .set_voice_name("whatsapp".into(), "Vitthal".into())
            .await
            .unwrap();
        let second = scan(&store, &dir).await.unwrap();
        assert_eq!(second.waiting.len(), 0);
        assert_eq!(store.voice_panel().await.unwrap().sources[4].lines, 1);
        let third = scan(&store, &dir).await.unwrap();
        assert_eq!(third.files, 0);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
