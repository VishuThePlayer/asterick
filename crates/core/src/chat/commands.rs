//! Reading a command line: its parts, the commands that ask every time, and whether a grant
//! covers it. Not a shell parser: what it cannot read asks every time, with Allow once and Deny.

use std::collections::HashSet;
use std::path::Path;

use super::paths::{PathKey, canon, key_of};
use super::protected::path_reason;

/// A command line, split into the parts a grant is checked against.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Split {
    /// Each part's words, with the quotes taken off.
    Parts(Vec<Vec<String>>),
    /// Why it cannot be read. It then asks every time.
    Opaque(&'static str),
}

/// Programs that run another command inside themselves, so the command they run cannot be read.
const WRAPPERS: [&str; 21] = [
    "bash",
    "sh",
    "zsh",
    "cmd",
    "powershell",
    "pwsh",
    "eval",
    "exec",
    "source",
    ".",
    "command",
    "builtin",
    "env",
    "sudo",
    "runas",
    "nohup",
    "time",
    "timeout",
    "xargs",
    "watch",
    "start",
];

/// The redirects that write nothing anyone reads; taken out before the line is read.
const HARMLESS: [&str; 4] = ["2>&1", "2>/dev/null", "&>/dev/null", ">/dev/null"];

const BUILDS: &str = "it builds part of itself while it runs ($ or `)";
const QUOTE: &str = "a quote is left open";
/// Any `<` or `>` left after the harmless ones: it reads or writes a real file.
pub const REDIRECT: &str = "it reads from or writes to a file with < or >";

struct Line {
    parts: Vec<Vec<String>>,
    words: Vec<String>,
    word: String,
    has: bool,
}

impl Line {
    fn end_word(&mut self) {
        if self.has {
            self.words.push(std::mem::take(&mut self.word));
            self.has = false;
        }
    }

    fn end_part(&mut self) {
        self.end_word();
        if !self.words.is_empty() {
            self.parts.push(std::mem::take(&mut self.words));
        }
    }
}

/// The parts of a simple command line, or why it cannot be read.
#[must_use]
pub fn split(line: &str) -> Split {
    // Each harmless redirect becomes a space, so no words join.
    let line = HARMLESS
        .iter()
        .fold(line.to_owned(), |line, token| line.replace(token, " "));
    let mut w = Line {
        parts: Vec::new(),
        words: Vec::new(),
        word: String::new(),
        has: false,
    };
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                w.has = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(c) => w.word.push(c),
                        None => return Split::Opaque(QUOTE),
                    }
                }
            }
            '"' => {
                w.has = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') => match chars.next() {
                            Some(c) => w.word.push(c),
                            None => return Split::Opaque(QUOTE),
                        },
                        Some('$' | '`') => return Split::Opaque(BUILDS),
                        Some(c) => w.word.push(c),
                        None => return Split::Opaque(QUOTE),
                    }
                }
            }
            '\\' => match chars.next() {
                Some('\n') => {}
                Some(c) => {
                    w.word.push(c);
                    w.has = true;
                }
                None => return Split::Opaque("it ends with a backslash"),
            },
            '$' | '`' => return Split::Opaque(BUILDS),
            '(' | ')' | '{' | '}' => return Split::Opaque("it groups commands"),
            '<' | '>' => return Split::Opaque(REDIRECT),
            '#' if !w.has => while chars.next_if(|c| *c != '\n').is_some() {},
            ' ' | '\t' | '\r' => w.end_word(),
            ';' | '\n' => w.end_part(),
            '&' if chars.next_if_eq(&'&').is_some() => w.end_part(),
            '&' => return Split::Opaque("it leaves a command running in the background"),
            '|' => {
                let _ = chars.next_if(|c| *c == '|' || *c == '&');
                w.end_part();
            }
            c => {
                w.word.push(c);
                w.has = true;
            }
        }
    }
    w.end_part();
    if w.parts.is_empty() {
        return Split::Opaque("it is empty");
    }
    for words in &w.parts {
        let first = &words[0];
        if first.contains('=') {
            return Split::Opaque("it sets a variable before the command");
        }
        if WRAPPERS.contains(&program(first).as_str()) {
            return Split::Opaque("it runs another command inside itself");
        }
    }
    Split::Parts(w.parts)
}

/// The file name of the first word, lower case, without .exe, .cmd or .bat.
fn program(word: &str) -> String {
    let name = word
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(word)
        .to_lowercase();
    for suffix in [".exe", ".cmd", ".bat"] {
        if let Some(stem) = name.strip_suffix(suffix) {
            return stem.to_owned();
        }
    }
    name
}

/// What the denylist needs to know besides the line.
#[derive(Debug, Default)]
pub struct Facts {
    /// The chat's working directory.
    pub workdir: Option<PathKey>,
    /// The port Asterick's server listens on.
    pub port: Option<u16>,
    /// The data directory's folder name, lower case.
    pub data_dir_name: Option<String>,
    /// Asterick's own data and config.
    pub asterick: Vec<PathKey>,
    /// His git aliases, from `git config --get-regexp ^alias\.` (see [`parse_aliases`]).
    pub git_aliases: HashSet<String>,
    /// A Python virtual environment is active in the child's environment.
    pub venv: bool,
}

/// The alias names in the output of `git config --get-regexp ^alias\.`.
#[must_use]
pub fn parse_aliases(output: &str) -> HashSet<String> {
    output
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter_map(|key| key.strip_prefix("alias."))
        .map(str::to_lowercase)
        .collect()
}

const KEY_FILES: [&str; 9] = [
    ".env",
    ".ssh",
    ".aws",
    ".git-credentials",
    "id_rsa",
    "id_ed25519",
    ".pem",
    ".npmrc",
    ".netrc",
];
const KEYS: &str = "it names a file that may hold keys";
const ITSELF: &str = "it reaches Asterick itself";
const GLOBAL: &str = "a global install";
const PUBLISHES: &str = "it publishes";
const UPLOADS: &str = "it uploads a file";
const SENDS: &str = "it sends files out";
const SYSTEM: &str = "it changes the system";
const DELETE: &str = "a recursive delete that may reach outside this folder";

/// Why this command asks every time, offering only Allow once and Deny, whatever was granted.
/// The whole command is protected if any part is.
#[must_use]
pub fn protected_reason(line: &str, split: &Split, facts: &Facts) -> Option<&'static str> {
    let lower = line.to_lowercase();
    if KEY_FILES.iter().any(|file| lower.contains(file)) {
        return Some(KEYS);
    }
    let mut own: Vec<String> = vec!["chat_grants".into()];
    if let Some(port) = facts.port {
        own.push(format!("127.0.0.1:{port}"));
        own.push(format!("localhost:{port}"));
    }
    own.extend(
        facts
            .data_dir_name
            .iter()
            .filter(|n| !n.is_empty())
            .cloned(),
    );
    if own.iter().any(|mark| lower.contains(mark.as_str())) {
        return Some(ITSELF);
    }
    let Split::Parts(parts) = split else {
        return None;
    };
    parts.iter().find_map(|words| part_reason(words, facts))
}

fn part_reason(words: &[String], facts: &Facts) -> Option<&'static str> {
    let args: Vec<&str> = words[1..].iter().map(String::as_str).collect();
    let has = |flag: &str| args.contains(&flag);
    let first_arg = args.iter().find(|a| !a.starts_with('-')).copied();
    let by_program = match program(&words[0]).as_str() {
        "git" => git_reason(words, &facts.git_aliases),
        "gh" => gh_reason(&args),
        "rm" | "rmdir" => delete_reason(&args, facts, Deleter::Unix),
        "del" | "rd" => delete_reason(&args, facts, Deleter::Windows),
        "find" if has("-delete") => delete_reason(&args, facts, Deleter::Find),
        "npm" | "pnpm" | "yarn" | "bun" => {
            if first_arg == Some("publish") {
                Some(PUBLISHES)
            } else if has("-g")
                || has("--global")
                || has("--location=global")
                || first_arg == Some("global")
            {
                Some(GLOBAL)
            } else {
                None
            }
        }
        "cargo" => match args.iter().find(|a| !a.starts_with(['-', '+'])).copied() {
            Some("install") => Some(GLOBAL),
            Some("publish" | "login") => Some(PUBLISHES),
            _ => None,
        },
        "pip" | "pip3" | "pipx" | "uv" if has("install") && !facts.venv => Some(GLOBAL),
        "python" | "python3" | "py"
            if args.windows(2).any(|w| w == ["-m", "pip"]) && has("install") && !facts.venv =>
        {
            Some(GLOBAL)
        }
        "winget" | "choco" | "scoop" | "msiexec" => Some(GLOBAL),
        "go" if first_arg == Some("install") => Some(GLOBAL),
        "dotnet"
            if args.windows(2).any(|w| w == ["tool", "install"])
                && (has("-g") || has("--global")) =>
        {
            Some(GLOBAL)
        }
        "curl" => curl_reason(&args),
        "wget"
            if args
                .iter()
                .any(|a| a.starts_with("--post-file") || a.starts_with("--body-file")) =>
        {
            Some(UPLOADS)
        }
        "scp" | "sftp" | "ftp" | "nc" | "ncat" | "twine" => Some(SENDS),
        "rsync" if args.iter().any(|a| !a.starts_with('-') && is_remote(a)) => Some(SENDS),
        "docker" if first_arg == Some("push") => Some(SENDS),
        "shutdown" | "reg" | "format" | "diskpart" | "bcdedit" | "schtasks" | "sc" | "net"
        | "setx" | "takeown" | "icacls" | "taskkill" => Some(SYSTEM),
        _ => None,
    };
    by_program.or_else(|| names_protected_path(words, facts))
}

/// `host:path` or `user@host:path`, not a drive letter such as `C:/x`.
fn is_remote(word: &str) -> bool {
    let Some((host, _)) = word.split_once(':') else {
        return false;
    };
    let drive = host.len() == 1 && host.chars().all(|c| c.is_ascii_alphabetic());
    !host.is_empty() && !drive
}

fn git_reason(words: &[String], aliases: &HashSet<String>) -> Option<&'static str> {
    let mut rest = words[1..].iter().map(String::as_str);
    let mut sub = None;
    while let Some(word) = rest.next() {
        match word {
            "-c" | "--config-env" => return Some("it changes what git runs"),
            flag if flag.starts_with("--config-env=") => return Some("it changes what git runs"),
            "-C" | "--git-dir" | "--work-tree" | "--namespace" => {
                rest.next();
            }
            flag if flag.starts_with('-') => {}
            name => {
                sub = Some(name);
                break;
            }
        }
    }
    let sub = sub?;
    let args: Vec<&str> = rest.collect();
    let has = |flag: &str| args.contains(&flag);
    let short = |letter: char| {
        args.iter()
            .any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains(letter))
    };
    match sub {
        _ if aliases.contains(&sub.to_lowercase()) => Some("a git alias can run anything"),
        "push" | "send-pack" => Some("git push"),
        "clean" => Some("git clean deletes files"),
        "reset" if has("--hard") => Some("git reset --hard throws work away"),
        "branch" if short('D') || (has("--delete") && has("--force")) => {
            Some("it deletes a branch by force")
        }
        "config" if !has("--get") && !has("--list") && !has("-l") => {
            Some("it changes what git runs")
        }
        "remote"
            if matches!(
                args.first(),
                Some(&("add" | "set-url" | "rename" | "remove" | "rm"))
            ) =>
        {
            Some("it changes where git pushes")
        }
        "filter-branch" | "filter-repo" | "update-ref" | "reflog" | "gc" | "prune" => {
            Some("it rewrites history")
        }
        _ if short('f')
            || args
                .iter()
                .any(|a| a.starts_with("--force") || *a == "--mirror") =>
        {
            Some("a forced git operation")
        }
        _ => None,
    }
}

fn gh_reason(args: &[&str]) -> Option<&'static str> {
    let mut subs = args.iter().filter(|a| !a.starts_with('-'));
    match (subs.next().copied(), subs.next().copied()) {
        (Some("release" | "gist" | "repo" | "auth" | "secret" | "api"), _)
        | (Some("pr"), Some("create" | "merge")) => Some("it publishes or changes GitHub"),
        _ => None,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Deleter {
    Unix,
    /// `del` and `rd`, whose switches start with `/`.
    Windows,
    Find,
}

fn delete_reason(args: &[&str], facts: &Facts, deleter: Deleter) -> Option<&'static str> {
    let recursive = match deleter {
        Deleter::Find => true,
        Deleter::Windows => args.iter().any(|a| a.eq_ignore_ascii_case("/s")),
        Deleter::Unix => args.iter().any(|a| {
            *a == "--recursive"
                || (a.starts_with('-') && !a.starts_with("--") && a.contains(['r', 'R']))
        }),
    };
    if !recursive {
        return None;
    }
    let targets: Vec<&str> = match deleter {
        // `find`'s paths come before its first expression.
        Deleter::Find => args
            .iter()
            .take_while(|a| !a.starts_with('-') && !matches!(**a, "(" | "!"))
            .copied()
            .collect(),
        Deleter::Windows => args
            .iter()
            .filter(|a| !a.starts_with('/'))
            .copied()
            .collect(),
        Deleter::Unix => args
            .iter()
            .filter(|a| !a.starts_with('-'))
            .copied()
            .collect(),
    };
    let Some(root) = &facts.workdir else {
        return Some(DELETE);
    };
    let reaches_out = |target: &str| {
        if target.contains(['~', '*', '?']) {
            return true;
        }
        match canon(Path::new(root.as_str()), target) {
            Ok(key) => {
                key == *root
                    || !key.is_under(root.as_str())
                    || key.parts().any(|part| part == ".git")
            }
            Err(_) => true,
        }
    };
    // `find -delete` with no path deletes from the working directory itself.
    if targets.is_empty() || targets.iter().any(|t| reaches_out(t)) {
        Some(DELETE)
    } else {
        None
    }
}

fn curl_reason(args: &[&str]) -> Option<&'static str> {
    let mut iter = args.iter().peekable();
    while let Some(arg) = iter.next() {
        let short = arg.starts_with('-') && !arg.starts_with("--");
        if *arg == "-T"
            || arg.starts_with("--upload-file")
            || *arg == "-F"
            || arg.starts_with("--form")
            || (short && arg.len() > 1 && arg[1..].contains(['T', 'F']))
        {
            return Some(UPLOADS);
        }
        let value = if *arg == "-d" || (arg.starts_with("--data") && !arg.contains('=')) {
            iter.peek().map(|next| **next)
        } else if let Some(rest) = arg.strip_prefix("-d") {
            Some(rest)
        } else if arg.starts_with("--data") {
            arg.split_once('=').map(|(_, value)| value)
        } else {
            None
        };
        if value.is_some_and(|value| value.starts_with('@')) {
            return Some(UPLOADS);
        }
    }
    None
}

/// A word, or the value after `=` in `--flag=value`, that resolves to a protected path.
fn names_protected_path(words: &[String], facts: &Facts) -> Option<&'static str> {
    let root = facts.workdir.as_ref()?;
    let root = Path::new(root.as_str());
    words.iter().skip(1).find_map(|word| {
        let word = if word.starts_with('-') {
            word.split_once('=')?.1
        } else {
            word.as_str()
        };
        let key = canon(root, word).ok()?;
        path_reason(&key, &facts.asterick)
    })
}

/// A grant `cargo test` covers a part whose first words are `cargo` and `test`, whole word by
/// whole word: `cargo test --all`, not `cargo testx` or `cargo install`.
#[must_use]
pub fn grant_covers(grant: &[String], part: &[String]) -> bool {
    !grant.is_empty()
        && grant.len() <= part.len()
        && grant
            .iter()
            .zip(part)
            .enumerate()
            .all(|(i, (granted, word))| {
                if i == 0 {
                    program(granted) == program(word)
                } else {
                    granted == word
                }
            })
}

/// What the gate does with a command, before any mode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandCheck {
    /// Every part is covered by a grant and nothing in it is protected.
    Covered,
    /// It asks; `every_time` offers only Allow once and Deny, and `reason` says why.
    Ask {
        every_time: bool,
        reason: Option<&'static str>,
    },
}

/// Checks `line` against the grants he gave, each a prefix of whole words.
#[must_use]
pub fn check(line: &str, grants: &[Vec<String>], facts: &Facts) -> CommandCheck {
    let split = split(line);
    if let Some(reason) = protected_reason(line, &split, facts) {
        return CommandCheck::Ask {
            every_time: true,
            reason: Some(reason),
        };
    }
    match split {
        Split::Opaque(reason) => CommandCheck::Ask {
            every_time: true,
            reason: Some(reason),
        },
        Split::Parts(parts) => {
            if parts
                .iter()
                .all(|part| grants.iter().any(|grant| grant_covers(grant, part)))
            {
                CommandCheck::Covered
            } else {
                CommandCheck::Ask {
                    every_time: false,
                    reason: None,
                }
            }
        }
    }
}

/// The line pushes with git, or cannot be read and names a push: allowed only by a permit he gave
/// for exactly this line, which asked every time. Anything else runs with the push blockers.
#[must_use]
pub fn is_push(line: &str) -> bool {
    match split(line) {
        Split::Parts(parts) => parts.iter().any(|words| {
            program(&words[0]) == "git" && git_reason(words, &HashSet::new()) == Some("git push")
        }),
        Split::Opaque(_) => line.to_lowercase().contains("push"),
    }
}

/// The working directory as a key, for [`Facts::workdir`].
#[must_use]
pub fn workdir_key(dir: &Path) -> Option<PathKey> {
    key_of(dir).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(parts: &[&[&str]]) -> Split {
        Split::Parts(
            parts
                .iter()
                .map(|part| part.iter().map(|w| (*w).to_owned()).collect())
                .collect(),
        )
    }

    #[test]
    fn split_reads_simple_lines_and_names_what_it_cannot() {
        for (line, split_as) in [
            ("cargo test --all", words(&[&["cargo", "test", "--all"]])),
            (
                "git status && cargo build; ls | wc -l",
                words(&[
                    &["git", "status"],
                    &["cargo", "build"],
                    &["ls"],
                    &["wc", "-l"],
                ]),
            ),
            (
                r#"echo 'a b' "c \" d" e\ f"#,
                words(&[&["echo", "a b", "c \" d", "e f"]]),
            ),
            (
                "cargo test 2>&1 | tail",
                words(&[&["cargo", "test"], &["tail"]]),
            ),
            ("ls >/dev/null # a note", words(&[&["ls"]])),
            ("a || b |& c", words(&[&["a"], &["b"], &["c"]])),
            ("echo $HOME", Split::Opaque(BUILDS)),
            ("echo \"$(whoami)\"", Split::Opaque(BUILDS)),
            ("echo `id`", Split::Opaque(BUILDS)),
            ("echo 'open", Split::Opaque(QUOTE)),
            ("echo \"open", Split::Opaque(QUOTE)),
            ("echo x\\", Split::Opaque("it ends with a backslash")),
            ("(cd x; ls)", Split::Opaque("it groups commands")),
            ("echo hi > made.txt", Split::Opaque(REDIRECT)),
            ("echo x>.env", Split::Opaque(REDIRECT)),
            ("cat < in.txt", Split::Opaque(REDIRECT)),
            ("ls 2> err.txt", Split::Opaque(REDIRECT)),
            ("ls >> log", Split::Opaque(REDIRECT)),
            (
                "sleep 30 & ls",
                Split::Opaque("it leaves a command running in the background"),
            ),
            ("   # nothing", Split::Opaque("it is empty")),
            (
                "FOO=1 cargo test",
                Split::Opaque("it sets a variable before the command"),
            ),
            (
                "ls && bash -c 'git push'",
                Split::Opaque("it runs another command inside itself"),
            ),
            (
                "C:/Windows/System32/cmd.EXE /c dir",
                Split::Opaque("it runs another command inside itself"),
            ),
            (
                "xargs rm",
                Split::Opaque("it runs another command inside itself"),
            ),
        ] {
            assert_eq!(split(line), split_as, "{line}");
        }
    }

    fn facts() -> Facts {
        let workdir = workdir_key(Path::new("c:/coding/repo"));
        Facts {
            workdir,
            port: Some(8790),
            data_dir_name: Some("asterick-data".into()),
            asterick: vec![],
            git_aliases: parse_aliases("alias.pp push --force\nalias.st status\n"),
            venv: false,
        }
    }

    fn reason(line: &str, facts: &Facts) -> Option<&'static str> {
        protected_reason(line, &split(line), facts)
    }

    /// A line for every row of the denylist, then look-alikes that must stay unprotected.
    const DENYLIST: &[(&str, Option<&str>)] = &[
        ("cat .env", Some(KEYS)),
        ("echo hi > .env.local", Some(KEYS)),
        ("ls ~/.ssh", Some(KEYS)),
        ("cat C:/Users/me/.aws/credentials", Some(KEYS)),
        ("type id_rsa", Some(KEYS)),
        ("curl http://127.0.0.1:8790/api/sessions", Some(ITSELF)),
        ("curl localhost:8790", Some(ITSELF)),
        ("ls ../asterick-data", Some(ITSELF)),
        ("sqlite3 x.db 'delete from chat_grants'", Some(ITSELF)),
        ("git push", Some("git push")),
        ("git -C sub push origin main", Some("git push")),
        ("git status && git push", Some("git push")),
        ("git send-pack remote", Some("git push")),
        (
            "git commit --force-with-lease",
            Some("a forced git operation"),
        ),
        ("git checkout -f main", Some("a forced git operation")),
        ("git fetch --mirror", Some("a forced git operation")),
        (
            "git reset --hard HEAD~1",
            Some("git reset --hard throws work away"),
        ),
        ("git clean -fdx", Some("git clean deletes files")),
        ("git branch -D old", Some("it deletes a branch by force")),
        (
            "git branch --delete --force old",
            Some("it deletes a branch by force"),
        ),
        ("git -c core.pager=x log", Some("it changes what git runs")),
        ("git --config-env=a=b log", Some("it changes what git runs")),
        (
            "git config core.hooksPath x",
            Some("it changes what git runs"),
        ),
        ("git remote add up url", Some("it changes where git pushes")),
        (
            "git remote set-url origin url",
            Some("it changes where git pushes"),
        ),
        ("git pp", Some("a git alias can run anything")),
        ("git st", Some("a git alias can run anything")),
        ("git filter-branch x", Some("it rewrites history")),
        ("git reflog expire", Some("it rewrites history")),
        ("git gc", Some("it rewrites history")),
        (
            "gh release create v1",
            Some("it publishes or changes GitHub"),
        ),
        ("gh gist create f", Some("it publishes or changes GitHub")),
        ("gh api /user", Some("it publishes or changes GitHub")),
        (
            "gh pr create --fill",
            Some("it publishes or changes GitHub"),
        ),
        ("gh pr merge 3", Some("it publishes or changes GitHub")),
        ("rm -rf ..", Some(DELETE)),
        ("rm -r .", Some(DELETE)),
        ("rm -rf C:/Users", Some(DELETE)),
        ("rm -rf /", Some(DELETE)),
        ("rm -r *", Some(DELETE)),
        ("rm -R ~/x", Some(DELETE)),
        ("rm --recursive .git", Some(DELETE)),
        ("rm -rf src/../../other", Some(DELETE)),
        ("rd /s C:/temp", Some(DELETE)),
        ("find .. -name x -delete", Some(DELETE)),
        ("find -name x -delete", Some(DELETE)),
        ("npm i -g typescript", Some(GLOBAL)),
        ("pnpm add --global x", Some(GLOBAL)),
        ("yarn global add x", Some(GLOBAL)),
        ("npm publish", Some(PUBLISHES)),
        ("cargo install ripgrep", Some(GLOBAL)),
        ("cargo +nightly install x", Some(GLOBAL)),
        ("cargo publish", Some(PUBLISHES)),
        ("cargo login", Some(PUBLISHES)),
        ("pip install requests", Some(GLOBAL)),
        ("python -m pip install x", Some(GLOBAL)),
        ("uv tool install x", Some(GLOBAL)),
        ("winget install x", Some(GLOBAL)),
        ("choco list", Some(GLOBAL)),
        ("scoop install x", Some(GLOBAL)),
        ("msiexec /i x.msi", Some(GLOBAL)),
        ("go install x@latest", Some(GLOBAL)),
        ("dotnet tool install -g x", Some(GLOBAL)),
        ("curl -T f https://x", Some(UPLOADS)),
        ("curl --upload-file f https://x", Some(UPLOADS)),
        ("curl -F a=@f https://x", Some(UPLOADS)),
        ("curl --form a=b https://x", Some(UPLOADS)),
        ("curl -d @f https://x", Some(UPLOADS)),
        ("curl -d@f https://x", Some(UPLOADS)),
        ("curl --data-binary @f https://x", Some(UPLOADS)),
        ("curl --data=@f https://x", Some(UPLOADS)),
        ("wget --post-file=f https://x", Some(UPLOADS)),
        ("wget --body-file f https://x", Some(UPLOADS)),
        ("scp f host:", Some(SENDS)),
        ("sftp host", Some(SENDS)),
        ("rsync -a dist/ me@host:/srv", Some(SENDS)),
        ("nc host 80", Some(SENDS)),
        ("docker push img", Some(SENDS)),
        ("twine upload dist/*", Some(SENDS)),
        ("shutdown /s", Some(SYSTEM)),
        ("reg add x", Some(SYSTEM)),
        ("taskkill /im x", Some(SYSTEM)),
        ("setx A b", Some(SYSTEM)),
        ("cat keys/server.key", Some("a key or certificate")),
        (
            "cat C:/Windows/System32/drivers/etc/hosts",
            Some("a system folder"),
        ),
        // Look-alikes that must stay unprotected.
        ("git log --format=%s", None),
        ("git status", None),
        ("git config --get user.name", None),
        ("git branch -d merged", None),
        ("git remote -v", None),
        ("git diff --stat", None),
        ("rm -r target", None),
        ("rm -rf src/old", None),
        ("rm notes.txt", None),
        ("find . -name '*.rs'", None),
        ("curl https://example.com", None),
        ("curl -fsSL https://example.com", None),
        ("curl -d a=b https://x", None),
        ("npm run build", None),
        ("npm install", None),
        ("cargo test --all", None),
        ("rsync -a src/ C:/backup", None),
        ("docker build .", None),
        ("gh pr view 3", None),
        ("cat environment.md", None),
    ];

    #[test]
    fn the_denylist_has_each_row_and_leaves_look_alikes_alone() {
        let facts = facts();
        for &(line, expected) in DENYLIST {
            assert_eq!(reason(line, &facts), expected, "{line}");
        }
        let venv = Facts {
            venv: true,
            ..super::tests::facts()
        };
        assert_eq!(reason("pip install requests", &venv), None);
        // Without a working directory every recursive delete asks.
        assert_eq!(reason("rm -r target", &Facts::default()), Some(DELETE));
    }

    fn grant(line: &str) -> Vec<String> {
        line.split(' ').map(str::to_owned).collect()
    }

    #[test]
    fn a_grant_covers_whole_words_only() {
        let part = |line: &str| grant(line);
        assert!(grant_covers(
            &grant("cargo test"),
            &part("cargo test --all")
        ));
        assert!(grant_covers(&grant("cargo test"), &part("cargo.exe test")));
        assert!(!grant_covers(&grant("cargo test"), &part("cargo testx")));
        assert!(!grant_covers(&grant("cargo test"), &part("cargo install")));
        assert!(!grant_covers(&grant("cargo test"), &part("cargo")));
        assert!(!grant_covers(&[], &part("cargo")));
    }

    #[test]
    fn git_push_asks_even_with_an_always_grant_for_git() {
        let every_time = |line: &str| check(line, &[grant("git")], &facts());
        assert_eq!(every_time("git status"), CommandCheck::Covered);
        assert_eq!(
            every_time("git push origin main"),
            CommandCheck::Ask {
                every_time: true,
                reason: Some("git push")
            }
        );
        assert!(matches!(
            every_time("git status && git push"),
            CommandCheck::Ask {
                every_time: true,
                ..
            }
        ));
    }

    #[test]
    fn every_part_of_a_chained_command_must_be_allowed() {
        let grants = [grant("git status")];
        assert_eq!(
            check("git status && cargo build", &grants, &facts()),
            CommandCheck::Ask {
                every_time: false,
                reason: None
            }
        );
        let both = [grant("git status"), grant("cargo build")];
        assert_eq!(
            check("git status && cargo build | tail", &both, &facts()),
            CommandCheck::Ask {
                every_time: false,
                reason: None
            }
        );
        let all = [grant("git status"), grant("cargo build"), grant("tail")];
        assert_eq!(
            check("git status && cargo build 2>&1 | tail", &all, &facts()),
            CommandCheck::Covered
        );
    }

    #[test]
    fn a_redirect_to_a_file_asks_every_time_even_with_a_grant() {
        for line in ["echo hi > made.txt", "echo x >> log", "cargo test 2> err"] {
            assert_eq!(
                check(line, &[grant("echo"), grant("cargo")], &facts()),
                CommandCheck::Ask {
                    every_time: true,
                    reason: Some(REDIRECT)
                },
                "{line}"
            );
        }
        // The harmless ones do not.
        assert_eq!(
            check(
                "cargo test >/dev/null 2>&1",
                &[grant("cargo test")],
                &facts()
            ),
            CommandCheck::Covered
        );
    }

    #[test]
    fn only_a_push_line_counts_as_a_push() {
        assert!(is_push("git push"));
        assert!(is_push("git status && git push origin"));
        assert!(is_push("bash -c 'git push'"));
        assert!(!is_push("git status"));
        assert!(!is_push("npm run push-docs"));
    }
}
