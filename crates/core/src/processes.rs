//! Processes that outlive the call that started them: a dev server, a watcher, a tunnel. Each
//! runs outside the per-call job, detached, with its output in a log file under the data
//! folder (never a pipe the server holds), so it survives the call and a server restart. A
//! registry (`processes.json`) remembers them by pid and start time, so a reused pid is never
//! taken for one of them.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::chat::Permit;
use crate::store::SessionId;

/// How long one URL check may take.
pub(crate) const URL_TIMEOUT: Duration = Duration::from_secs(5);

/// What starts, reads and stops a detached process: the real one, or a fake in tests.
pub trait Launcher: Send + Sync {
    /// Starts `line` in `cwd` with its output appended to `log`; its pid. Only with a permit
    /// for exactly this line: he was asked.
    fn start(&self, permit: &Permit, line: &str, cwd: &Path, log: &Path) -> io::Result<u32>;
    /// When the process with this pid started (seconds since the epoch), while it runs.
    fn started_at(&self, pid: u32) -> Option<u64>;
    /// Stops the process and everything it started.
    fn kill_tree(&self, pid: u32) -> io::Result<()>;
}

/// One process the registry knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub session: SessionId,
    pub name: String,
    pub command: String,
    pub cwd: PathBuf,
    pub pid: u32,
    /// The process's own start time, against pid reuse.
    pub started_at: u64,
    pub log: PathBuf,
    #[serde(default)]
    pub ended: bool,
    /// The address it serves, when one was given and answered.
    #[serde(default)]
    pub url: Option<String>,
}

/// The background processes of every chat, kept in `<dir>/processes.json`.
pub struct Processes {
    pub(crate) dir: PathBuf,
    pub(crate) launcher: Arc<dyn Launcher>,
    entries: Mutex<Vec<Entry>>,
    pub(crate) http: reqwest::Client,
}

impl Processes {
    /// Reads the registry in `dir`; an entry whose process is gone, or whose pid now names
    /// another process, is marked ended.
    #[must_use]
    pub fn open(dir: PathBuf, launcher: Arc<dyn Launcher>) -> Self {
        let mut entries: Vec<Entry> = std::fs::read(dir.join("processes.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        for entry in &mut entries {
            entry.ended |= launcher.started_at(entry.pid) != Some(entry.started_at);
        }
        let processes = Self {
            dir,
            launcher,
            entries: Mutex::new(entries),
            http: reqwest::Client::new(),
        };
        processes.save();
        processes
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn save(&self) {
        let entries = self.lock().clone();
        if std::fs::create_dir_all(&self.dir).is_err() {
            return;
        }
        if let Ok(bytes) = serde_json::to_vec_pretty(&entries)
            && let Err(error) = std::fs::write(self.dir.join("processes.json"), bytes)
        {
            tracing::warn!(%error, "the process registry could not be saved");
        }
    }

    /// Every process of a chat, newest first, with whether it still runs.
    #[must_use]
    pub fn of(&self, session: SessionId) -> Vec<Entry> {
        let mut changed = false;
        let list: Vec<Entry> = {
            let mut entries = self.lock();
            for entry in entries.iter_mut().filter(|entry| !entry.ended) {
                if self.launcher.started_at(entry.pid) != Some(entry.started_at) {
                    entry.ended = true;
                    changed = true;
                }
            }
            entries.iter().rev().filter(|entry| entry.session == session).cloned().collect()
        };
        if changed {
            self.save();
        }
        list
    }

    pub(crate) fn find(&self, session: SessionId, id: &str) -> Option<Entry> {
        self.of(session).into_iter().find(|entry| entry.id == id)
    }

    /// Stops a process of this chat and everything it started.
    ///
    /// # Errors
    ///
    /// When there is no such process, or it could not be stopped.
    pub fn stop(&self, session: SessionId, id: &str) -> io::Result<Entry> {
        let entry = self
            .find(session, id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("no process {id} in this chat")))?;
        if !entry.ended {
            self.launcher.kill_tree(entry.pid)?;
        }
        let mut entries = self.lock();
        let mut ended = entry.clone();
        for known in entries.iter_mut().filter(|known| known.id == id) {
            known.ended = true;
            ended = known.clone();
        }
        drop(entries);
        self.save();
        Ok(ended)
    }

    /// The last lines of a process's log.
    #[must_use]
    pub fn tail(entry: &Entry, lines: usize) -> String {
        let text = std::fs::read(&entry.log)
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .unwrap_or_default();
        let all: Vec<&str> = text.lines().collect();
        all[all.len().saturating_sub(lines)..].join("\n")
    }

    /// Where a process's output goes: `<dir>/logs/<id>.log`, its folder made.
    pub(crate) fn log_path(&self, id: &str) -> io::Result<PathBuf> {
        let logs = self.dir.join("logs");
        std::fs::create_dir_all(&logs)?;
        Ok(logs.join(format!("{id}.log")))
    }

    pub(crate) fn register(&self, entry: Entry) {
        self.lock().push(entry);
        self.save();
    }

    pub(crate) fn set_url(&self, id: &str, url: &str) {
        for entry in self.lock().iter_mut().filter(|entry| entry.id == id) {
            entry.url = Some(url.to_owned());
        }
        self.save();
    }

    /// The status of a GET to `url`, when it answered.
    pub(crate) async fn answers(&self, url: &str) -> Option<u16> {
        let response = self.http.get(url).timeout(URL_TIMEOUT).send().await.ok()?;
        Some(response.status().as_u16())
    }
}

/// An address `check_url` and `start_process` may fetch: this machine (any port), or https.
#[must_use]
pub fn fetchable(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (local && matches!(parsed.scheme(), "http" | "https")) || parsed.scheme() == "https"
}

/// The line a tool result carries for each address it fetched, read by the "live" check.
#[must_use]
pub fn checked_line(url: &str, status: u16) -> String {
    format!("checked: {url} {status}")
}

/// The real launcher: Git Bash, detached from the server and outside any job, output to the log.
pub struct Detached {
    bash: PathBuf,
    env: Vec<(String, String)>,
}

impl Detached {
    #[must_use]
    pub fn new(bash: PathBuf, env: Vec<(String, String)>) -> Self {
        Self { bash, env }
    }
}

#[cfg(windows)]
const DETACHED_FLAGS: u32 = 0x0800_0000 | 0x0000_0200; // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

impl Launcher for Detached {
    fn start(&self, permit: &Permit, line: &str, cwd: &Path, log: &Path) -> io::Result<u32> {
        if !permit.covers_command(line) {
            return Err(io::Error::other("no permit for this command"));
        }
        let out = std::fs::OpenOptions::new().create(true).append(true).open(log)?;
        let err = out.try_clone()?;
        let mut command = std::process::Command::new(&self.bash);
        command
            .args(["--noprofile", "--norc", "-c", line])
            .current_dir(cwd)
            .stdin(std::process::Stdio::null())
            .stdout(out)
            .stderr(err)
            .env_clear()
            .envs(self.env.iter().cloned());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Out of the server's own job when it is in one, so the server ending does not end it.
            command.creation_flags(DETACHED_FLAGS | CREATE_BREAKAWAY_FROM_JOB);
            match command.spawn() {
                Ok(child) => return Ok(child.id()),
                // A job that does not allow breaking away: started inside it, which still outlives the call.
                Err(failure) if failure.kind() == io::ErrorKind::PermissionDenied => {
                    command.creation_flags(DETACHED_FLAGS);
                }
                Err(failure) => return Err(failure),
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        Ok(command.spawn()?.id())
    }

    fn started_at(&self, pid: u32) -> Option<u64> {
        let pid = sysinfo::Pid::from_u32(pid);
        let mut system = sysinfo::System::new().ok()?;
        system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        system.process(pid).map(sysinfo::Process::start_time)
    }

    fn kill_tree(&self, pid: u32) -> io::Result<()> {
        #[cfg(windows)]
        let status = std::process::Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).status()?;
        #[cfg(not(windows))]
        let status = std::process::Command::new("kill").args(["-TERM", &format!("-{pid}")]).status()?;
        if status.success() {
            Ok(())
        } else {
            Err(io::Error::other(format!("the process {pid} could not be stopped")))
        }
    }
}
