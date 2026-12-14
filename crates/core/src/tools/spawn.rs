//! Running one command for a chat: Git for Windows' bash, no stdin, no keys in its environment,
//! inside a job object so a timeout or Stop kills everything it started.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::mpsc;

use crate::chat::Permit;
use crate::chat::commands::is_push;

/// Ends a command early when it completes.
pub type Stop<'a> = Pin<Box<dyn Future<Output = ()> + Send + 'a>>;

/// What to run, where, and for how long at most.
#[derive(Debug, Clone)]
pub struct CommandSpec {
    pub line: String,
    pub cwd: PathBuf,
    pub timeout: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// It ended on its own; `None` when it was killed by something else.
    Exit(Option<i32>),
    TimedOut,
    Stopped,
}

#[derive(Debug, Clone)]
pub struct Finished {
    pub ended: Ended,
    pub seconds: f64,
    /// The first line says how it ended; then the head and tail of the output.
    pub for_model: String,
}

#[async_trait]
pub trait Spawner: Send + Sync {
    /// Runs one command to its end. `out` gets the output as it comes; `stop` ends it early.
    async fn run(
        &self,
        permit: &Permit,
        spec: &CommandSpec,
        out: mpsc::Sender<String>,
        stop: Stop<'_>,
    ) -> io::Result<Finished>;
}

/// The default `[chat] shell`.
pub const GIT_BASH: &str = "C:/Program Files/Git/bin/bash.exe";

/// The real spawner.
#[derive(Debug, Clone)]
pub struct Shell {
    bash: PathBuf,
    /// Names of the variables that hold his keys.
    key_envs: Vec<String>,
    /// The keys themselves, so a key copied into a variable with an innocent name is dropped too.
    key_values: Vec<String>,
    /// The environment the child's is made from; the server's own when `None`.
    vars: Option<Vec<(String, String)>>,
}

impl Shell {
    #[must_use]
    pub fn new(bash: PathBuf, key_envs: Vec<String>, key_values: Vec<String>) -> Self {
        Self {
            bash,
            key_envs,
            key_values,
            vars: None,
        }
    }

    /// The bash the commands run in.
    #[must_use]
    pub fn bash(&self) -> &std::path::Path {
        &self.bash
    }

    /// The environment a command gets: the server's own, with every key taken out.
    #[must_use]
    pub fn child_env(&self) -> Vec<(String, String)> {
        let vars = self.vars.clone().unwrap_or_else(|| std::env::vars().collect());
        clean_env(vars.into_iter(), &self.key_envs, &self.key_values, false)
    }

    #[cfg(test)]
    fn with_vars(mut self, vars: Vec<(String, String)>) -> Self {
        self.vars = Some(vars);
        self
    }
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// A job that kills every process in it when it is closed.
#[cfg(windows)]
fn kill_tree_job() -> io::Result<win32job::Job> {
    let mut limits = win32job::ExtendedLimitInfo::new();
    limits.limit_kill_on_job_close();
    win32job::Job::create_with_limit_info(&limits).map_err(io::Error::other)
}

#[async_trait]
impl Spawner for Shell {
    async fn run(
        &self,
        permit: &Permit,
        spec: &CommandSpec,
        out: mpsc::Sender<String>,
        mut stop: Stop<'_>,
    ) -> io::Result<Finished> {
        if !permit.covers_command(&spec.line) {
            return Err(io::Error::other("no permit for this command"));
        }
        // The permit is for exactly this line, and a push always asks: he allowed this push.
        let allowed_push = is_push(&spec.line);
        let vars = self
            .vars
            .clone()
            .unwrap_or_else(|| std::env::vars().collect());
        let mut command = tokio::process::Command::new(&self.bash);
        command
            .args(["--noprofile", "--norc", "-c", &spec.line])
            .current_dir(&spec.cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .env_clear()
            .envs(clean_env(
                vars.into_iter(),
                &self.key_envs,
                &self.key_values,
                allowed_push,
            ));
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);

        // Closing the job kills every process the command started, however deep.
        #[cfg(windows)]
        let job = kill_tree_job()?;
        let mut child = command.spawn()?;
        #[cfg(windows)]
        {
            let handle = child
                .raw_handle()
                .ok_or_else(|| io::Error::other("the command ended before it could be watched"))?;
            if let Err(error) = job.assign_process(handle as isize) {
                let _ = child.start_kill();
                return Err(io::Error::other(error));
            }
        }

        let missing = || io::Error::other("the command's output was not captured");
        let mut stdout = child.stdout.take().ok_or_else(missing)?;
        let mut stderr = child.stderr.take().ok_or_else(missing)?;
        let mut kept = Kept::new(out);
        let started = Instant::now();
        let deadline = tokio::time::sleep(spec.timeout);
        tokio::pin!(deadline);
        let pump = async {
            let (mut a, mut b) = ([0u8; 4096], [0u8; 4096]);
            let (mut out_open, mut err_open) = (true, true);
            let mut tick = tokio::time::interval(Duration::from_millis(100));
            loop {
                tokio::select! {
                    read = stdout.read(&mut a), if out_open => match read? {
                        0 => out_open = false,
                        n => kept.push(&a[..n]).await,
                    },
                    read = stderr.read(&mut b), if err_open => match read? {
                        0 => err_open = false,
                        n => kept.push(&b[..n]).await,
                    },
                    _ = tick.tick() => kept.flush().await,
                    status = child.wait() => break io::Result::Ok(Ended::Exit(status?.code())),
                }
            }
        };
        let ended = tokio::select! {
            ended = pump => ended?,
            () = &mut deadline => Ended::TimedOut,
            () = &mut stop => Ended::Stopped,
        };
        // What is still in the pipes, for at most 200 ms; a background child must not hold us here.
        kept.drain(&mut stdout, &mut stderr, Duration::from_millis(200))
            .await;
        // A timeout, Stop, and anything left running after a normal exit: all killed here.
        let _ = child.start_kill();
        #[cfg(windows)]
        drop(job);
        let _ = child.wait().await;
        kept.finish().await;
        let seconds = started.elapsed().as_secs_f64();
        Ok(Finished {
            for_model: kept.for_model(ended, seconds, spec.timeout),
            ended,
            seconds,
        })
    }
}

/// The child's environment: no keys, no pager, no prompt, no colour, and unless this is a push
/// he allowed, nothing git could sign in with.
fn clean_env(
    vars: impl Iterator<Item = (String, String)>,
    key_envs: &[String],
    key_values: &[String],
    allowed_push: bool,
) -> Vec<(String, String)> {
    const MARKS: [&str; 7] = [
        "KEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "PASSWD",
        "CREDENTIAL",
        "COOKIE",
    ];
    // No pager, no prompt, no colour codes, no watch mode: there is no keyboard on the other end.
    const FIXED: [(&str, &str); 6] = [
        ("TERM", "dumb"),
        ("NO_COLOR", "1"),
        ("CI", "1"),
        ("PAGER", "cat"),
        ("GIT_PAGER", "cat"),
        ("GIT_TERMINAL_PROMPT", "0"),
    ];
    let blockers = push_blockers();
    let mut env: Vec<(String, String)> = vars
        .filter(|(name, value)| {
            let upper = name.to_uppercase();
            !key_envs.iter().any(|key| key.eq_ignore_ascii_case(name))
                && !MARKS.iter().any(|mark| upper.contains(mark))
                && upper != "SSH_AUTH_SOCK"
                && !upper.starts_with("GIT_CONFIG")
                && !upper.ends_with("ASKPASS")
                && !FIXED.iter().any(|(fixed, _)| *fixed == upper)
                && !blockers.iter().any(|(blocker, _)| *blocker == upper)
                // A key copied into a variable with an innocent name.
                && !key_values
                    .iter()
                    .any(|key| !key.is_empty() && value.contains(key.as_str()))
        })
        .collect();
    env.extend(
        FIXED
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned())),
    );
    if !allowed_push {
        env.extend(blockers);
    }
    env
}

/// A push that slips through a script has nothing to sign in with.
fn push_blockers() -> Vec<(String, String)> {
    [
        ("GCM_INTERACTIVE", "never"),
        // What `git -c credential.helper=` sets: no helper. Not `GIT_CONFIG_KEY_0`, so no line
        // of the child's `env` names a key.
        ("GIT_CONFIG_PARAMETERS", "'credential.helper='"),
        (
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o IdentityFile=/dev/null",
        ),
    ]
    .iter()
    .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
    .collect()
}

/// How much the pane gets per command.
const PANE_LIMIT: usize = 1024 * 1024;
/// A flush is sent once this much has gathered, or on the 100 ms tick.
const FLUSH_AT: usize = 4096;
/// The model gets the first and the last this many characters.
const HEAD: usize = 15_000;
const TAIL: usize = 15_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ansi {
    Text,
    Esc,
    Csi,
    Osc,
    OscEsc,
}

/// Decodes the output, strips ANSI codes, sends it on in pieces, and keeps the head and tail.
struct Kept {
    out: mpsc::Sender<String>,
    /// The start of a character whose other bytes have not come yet.
    pending: Vec<u8>,
    ansi: Ansi,
    gathered: String,
    sent: usize,
    hidden: bool,
    head: String,
    head_chars: usize,
    tail: VecDeque<char>,
    left_out: usize,
}

impl Kept {
    fn new(out: mpsc::Sender<String>) -> Self {
        Self {
            out,
            pending: Vec::new(),
            ansi: Ansi::Text,
            gathered: String::new(),
            sent: 0,
            hidden: false,
            head: String::new(),
            head_chars: 0,
            tail: VecDeque::new(),
            left_out: 0,
        }
    }

    async fn push(&mut self, bytes: &[u8]) {
        let mut pending = std::mem::take(&mut self.pending);
        pending.extend_from_slice(bytes);
        let mut start = 0;
        while start < pending.len() {
            match std::str::from_utf8(&pending[start..]) {
                Ok(text) => {
                    self.text(text);
                    start = pending.len();
                }
                Err(error) => {
                    let good = error.valid_up_to();
                    if let Ok(text) = std::str::from_utf8(&pending[start..start + good]) {
                        self.text(text);
                    }
                    start += good;
                    match error.error_len() {
                        Some(bad) => {
                            self.text("\u{FFFD}");
                            start += bad;
                        }
                        // An unfinished character: the rest comes with the next chunk.
                        None => break,
                    }
                }
            }
        }
        pending.drain(..start);
        self.pending = pending;
        if self.gathered.len() >= FLUSH_AT {
            self.flush().await;
        }
    }

    fn text(&mut self, text: &str) {
        for c in text.chars() {
            let keep = match self.ansi {
                Ansi::Text if c == '\u{1b}' => {
                    self.ansi = Ansi::Esc;
                    false
                }
                Ansi::Text => c == '\n' || c == '\t' || !c.is_control(),
                Ansi::Esc => {
                    self.ansi = match c {
                        '[' => Ansi::Csi,
                        ']' => Ansi::Osc,
                        _ => Ansi::Text,
                    };
                    false
                }
                Ansi::Csi => {
                    if ('\u{40}'..='\u{7e}').contains(&c) {
                        self.ansi = Ansi::Text;
                    }
                    false
                }
                Ansi::Osc => {
                    match c {
                        '\u{7}' => self.ansi = Ansi::Text,
                        '\u{1b}' => self.ansi = Ansi::OscEsc,
                        _ => {}
                    }
                    false
                }
                Ansi::OscEsc => {
                    self.ansi = Ansi::Text;
                    false
                }
            };
            if keep {
                self.keep(c);
            }
        }
    }

    fn keep(&mut self, c: char) {
        if self.head_chars < HEAD {
            self.head.push(c);
            self.head_chars += 1;
        } else {
            self.tail.push_back(c);
            if self.tail.len() > TAIL {
                self.tail.pop_front();
                self.left_out += 1;
            }
        }
        if !self.hidden {
            self.gathered.push(c);
        }
    }

    async fn flush(&mut self) {
        if self.gathered.is_empty() {
            return;
        }
        let chunk = std::mem::take(&mut self.gathered);
        self.sent += chunk.len();
        let _ = self.out.send(chunk).await;
        if self.sent >= PANE_LIMIT && !self.hidden {
            self.hidden = true;
            let _ = self
                .out
                .send("\noutput hidden: too much\n".to_owned())
                .await;
        }
    }

    /// Reads what is left in both pipes, for at most `limit`.
    async fn drain<A, B>(&mut self, stdout: &mut A, stderr: &mut B, limit: Duration)
    where
        A: AsyncRead + Unpin + Send,
        B: AsyncRead + Unpin + Send,
    {
        let rest = async {
            let (mut a, mut b) = ([0u8; 4096], [0u8; 4096]);
            let (mut out_open, mut err_open) = (true, true);
            while out_open || err_open {
                tokio::select! {
                    read = stdout.read(&mut a), if out_open => match read {
                        Ok(0) | Err(_) => out_open = false,
                        Ok(n) => self.push(&a[..n]).await,
                    },
                    read = stderr.read(&mut b), if err_open => match read {
                        Ok(0) | Err(_) => err_open = false,
                        Ok(n) => self.push(&b[..n]).await,
                    },
                }
            }
        };
        let _ = tokio::time::timeout(limit, rest).await;
    }

    async fn finish(&mut self) {
        if !self.pending.is_empty() {
            self.pending.clear();
            self.text("\u{FFFD}");
        }
        self.flush().await;
    }

    fn for_model(&self, ended: Ended, seconds: f64, timeout: Duration) -> String {
        let first = match ended {
            Ended::Exit(Some(code)) => format!("exit {code} in {seconds:.1} s"),
            Ended::Exit(None) => format!("killed after {seconds:.1} s"),
            Ended::TimedOut => format!("stopped after {} s (timeout)", timeout.as_secs()),
            Ended::Stopped => "stopped by the user".to_owned(),
        };
        let mut text = format!("{first}\n{}", self.head);
        if self.left_out > 0 {
            let _ = write!(text, "\n... {} characters left out ...\n", self.left_out);
        }
        text.extend(self.tail.iter());
        text
    }
}

/// The denylist's one fixed read, which takes no permit: the output of `git config --get-regexp ^alias\.` in `dir`; empty when git is missing, the
/// folder is no repository, or it takes longer than 5 seconds.
pub async fn git_aliases(dir: &std::path::Path) -> String {
    let mut command = tokio::process::Command::new("git");
    command
        .args(["config", "--get-regexp", r"^alias\."])
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    match tokio::time::timeout(Duration::from_secs(5), command.output()).await {
        Ok(Ok(output)) => String::from_utf8_lossy(&output.stdout).into_owned(),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::chat::Action;

    fn permit(line: &str) -> Permit {
        Permit::for_test(Action::Command {
            line: line.to_owned(),
        })
    }

    fn spec(line: &str, cwd: &Path, timeout: Duration) -> CommandSpec {
        CommandSpec {
            line: line.to_owned(),
            cwd: cwd.to_path_buf(),
            timeout,
        }
    }

    fn never<'a>() -> Stop<'a> {
        Box::pin(std::future::pending())
    }

    /// Runs `line` and gathers every chunk the pane would get.
    async fn run(
        shell: &Shell,
        line: &str,
        timeout: Duration,
        stop: Stop<'_>,
    ) -> (io::Result<Finished>, Vec<String>) {
        let (out, mut chunks) = mpsc::channel(64);
        let cwd = std::env::temp_dir();
        let gather = async {
            let mut all = Vec::new();
            while let Some(chunk) = chunks.recv().await {
                all.push(chunk);
            }
            all
        };
        let spec = spec(line, &cwd, timeout);
        let permit = permit(line);
        tokio::join!(shell.run(&permit, &spec, out, stop), gather)
    }

    fn shell() -> Shell {
        Shell::new(GIT_BASH.into(), vec![], vec![])
    }

    #[tokio::test]
    async fn nothing_runs_without_a_permit_for_that_line() {
        let (out, _chunks) = mpsc::channel(4);
        let spec = spec("echo hi", &std::env::temp_dir(), Duration::from_secs(5));
        let other = permit("echo bye");
        assert!(shell().run(&other, &spec, out, never()).await.is_err());
    }

    #[tokio::test]
    async fn output_streams_in_pieces_and_the_model_gets_how_it_ended() {
        let (finished, chunks) = run(
            &shell(),
            "echo one; sleep 0.4; printf '\\033[31mtwo\\033[0m\\n'; exit 3",
            Duration::from_secs(10),
            never(),
        )
        .await;
        let finished = finished.unwrap();
        assert_eq!(finished.ended, Ended::Exit(Some(3)));
        assert!(chunks.len() >= 2, "{chunks:?}");
        assert_eq!(chunks.concat(), "one\ntwo\n");
        assert!(
            finished.for_model.starts_with("exit 3 in "),
            "{}",
            finished.for_model
        );
        assert!(finished.for_model.ends_with("\none\ntwo\n"));
    }

    #[tokio::test]
    async fn the_child_sees_no_api_key() {
        let mut vars: Vec<(String, String)> = std::env::vars().collect();
        vars.extend(
            [
                ("OPENAI_API_KEY", "sk-fake-1234567"),
                ("GITHUB_TOKEN", "ghp_fake"),
                ("MY_SECRET", "hush"),
                ("GROQ", "gsk-fake"),
                ("INNOCENT", "copy-sk-fake-1234567"),
                ("SSH_AUTH_SOCK", "/tmp/agent"),
            ]
            .map(|(name, value)| (name.to_owned(), value.to_owned())),
        );
        let shell = Shell::new(
            GIT_BASH.into(),
            vec!["groq".into()],
            vec!["sk-fake-1234567".into()],
        )
        .with_vars(vars);
        let (finished, chunks) = run(&shell, "env", Duration::from_secs(10), never()).await;
        assert_eq!(finished.unwrap().ended, Ended::Exit(Some(0)));
        let all = chunks.concat();
        assert!(all.contains("TERM=dumb"), "{all}");
        for line in all.lines() {
            let name = line.split('=').next().unwrap_or_default().to_uppercase();
            for mark in ["KEY", "TOKEN", "SECRET"] {
                assert!(!name.contains(mark), "{line}");
            }
            for fake in ["sk-fake", "ghp_fake", "hush", "gsk-fake", "/tmp/agent"] {
                assert!(!line.contains(fake), "{line}");
            }
        }
    }

    #[tokio::test]
    async fn a_timeout_kills_the_whole_tree() {
        let dir = std::env::temp_dir().join(format!("asterick-spawn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("late.txt");
        let line = format!(
            "(sleep 3; echo late > '{}') & sleep 30",
            marker.display().to_string().replace('\\', "/")
        );
        let (finished, _) = run(&shell(), &line, Duration::from_secs(1), never()).await;
        let finished = finished.unwrap();
        assert_eq!(finished.ended, Ended::TimedOut);
        assert!(finished.seconds < 5.0, "{}", finished.seconds);
        assert!(
            finished
                .for_model
                .starts_with("stopped after 1 s (timeout)")
        );
        // Had the background child lived, it would have written the marker by now.
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert!(!marker.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn stop_ends_it_early() {
        let stop: Stop<'_> = Box::pin(tokio::time::sleep(Duration::from_millis(300)));
        let (finished, _) = run(&shell(), "sleep 30", Duration::from_secs(60), stop).await;
        let finished = finished.unwrap();
        assert_eq!(finished.ended, Ended::Stopped);
        assert_eq!(
            finished.for_model.lines().next(),
            Some("stopped by the user")
        );
    }

    #[test]
    fn the_push_blockers_are_there_unless_he_allowed_a_push() {
        let vars = || {
            [
                ("PATH", "x"),
                ("GIT_CONFIG_COUNT", "3"),
                ("GIT_ASKPASS", "x"),
            ]
            .map(|(n, v)| (n.to_owned(), v.to_owned()))
            .into_iter()
        };
        let blocked = clean_env(vars(), &[], &[], false);
        let count =
            |env: &[(String, String)], name: &str| env.iter().filter(|(n, _)| n == name).count();
        assert_eq!(count(&blocked, "GIT_CONFIG_COUNT"), 0);
        assert!(blocked.contains(&(
            "GIT_CONFIG_PARAMETERS".into(),
            "'credential.helper='".into()
        )));
        assert_eq!(count(&blocked, "GIT_SSH_COMMAND"), 1);
        assert_eq!(count(&blocked, "GIT_ASKPASS"), 0);
        assert_eq!(count(&blocked, "PATH"), 1);
        let allowed = clean_env(vars(), &[], &[], true);
        assert_eq!(count(&allowed, "GIT_CONFIG_PARAMETERS"), 0);
        assert_eq!(count(&allowed, "GIT_SSH_COMMAND"), 0);
        assert_eq!(count(&allowed, "GIT_TERMINAL_PROMPT"), 1);
    }

    #[tokio::test]
    async fn kept_decodes_split_characters_and_keeps_head_and_tail() {
        let (out, mut chunks) = mpsc::channel(4096);
        let mut kept = Kept::new(out);
        let euro = "€".as_bytes();
        kept.push(&euro[..1]).await;
        kept.push(&euro[1..]).await;
        kept.push(b"\x1b]0;title\x07\x1b[1mok\x1b[0m\r\n").await;
        kept.flush().await;
        assert_eq!(chunks.recv().await.unwrap(), "€ok\n");

        kept.push("a".repeat(HEAD + TAIL + 10).as_bytes()).await;
        kept.finish().await;
        let text = kept.for_model(Ended::Exit(Some(0)), 1.0, Duration::from_secs(1));
        assert!(
            text.contains("... 14 characters left out ..."),
            "{}",
            &text[..50]
        );
        assert!(text.len() < HEAD + TAIL + 100);
    }

    #[tokio::test]
    async fn the_pane_gets_at_most_a_megabyte() {
        let (out, mut chunks) = mpsc::channel::<String>(64);
        let gather = tokio::spawn(async move {
            let mut all = String::new();
            while let Some(chunk) = chunks.recv().await {
                all.push_str(&chunk);
            }
            all
        });
        let mut kept = Kept::new(out);
        let line = "x".repeat(1000) + "\n";
        for _ in 0..2000 {
            kept.push(line.as_bytes()).await;
        }
        kept.finish().await;
        drop(kept);
        let all = gather.await.unwrap();
        assert!(all.len() < PANE_LIMIT + 2 * FLUSH_AT, "{}", all.len());
        assert!(all.ends_with("\noutput hidden: too much\n"));
    }
}
