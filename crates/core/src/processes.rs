//! Processes that outlive the call that started them: a dev server, a watcher, a tunnel. Each
//! runs outside the per-call job, detached, with its output in a log file under the data
//! folder (never a pipe the server holds), so it survives the call and a server restart. A
//! registry (`processes.json`) remembers them by pid and start time, so a reused pid is never
//! taken for one of them. On Windows each runs in its own job object: Git Bash's `exec` chain
//! (bash, npm's shell script, node) breaks the parent links `taskkill /T` follows, but nothing
//! leaves a job, so Stop ends the whole tree. A process is called ended only when no member of it
//! lives and its address refuses a connection.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::chat::Permit;
use crate::store::SessionId;

/// How long one URL check may take.
pub(crate) const URL_TIMEOUT: Duration = Duration::from_secs(5);
/// After a stop: this many looks, this far apart, for a member still alive or a port still open.
const STOP_CHECKS: u32 = 3;
const STOP_CHECK_GAP: Duration = Duration::from_secs(1);

/// One live process of a background process's tree, by pid and its own start time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member {
    pub pid: u32,
    pub started_at: u64,
}

/// What starts, reads and stops a detached process: the real one, or a fake in tests.
pub trait Launcher: Send + Sync {
    /// Starts `line` in `cwd` with its output appended to `log`; its pid. Only with a permit
    /// for exactly this line: he was asked.
    fn start(&self, permit: &Permit, line: &str, cwd: &Path, log: &Path) -> io::Result<u32>;
    /// When the process with this pid started (seconds since the epoch), while it runs.
    fn started_at(&self, pid: u32) -> Option<u64>;
    /// Stops the process and everything it started; `known` are its members last seen, for
    /// when the launcher no longer holds its job (a restarted server).
    fn kill_tree(&self, pid: u32, known: &[Member]) -> io::Result<()>;
    /// The members of the tree started as `pid` that still run: its job's while this launcher
    /// holds it, else those of `known` whose pid still names the same process.
    fn members(&self, pid: u32, known: &[Member]) -> Vec<Member> {
        let _ = pid;
        known
            .iter()
            .filter(|member| self.started_at(member.pid) == Some(member.started_at))
            .copied()
            .collect()
    }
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
    /// Every live process of its tree when last looked at, so a restarted server can still stop
    /// what the first pid started.
    #[serde(default)]
    pub members: Vec<Member>,
}

impl Entry {
    /// The members known so far, the first process among them.
    fn known(&self) -> Vec<Member> {
        let first = Member { pid: self.pid, started_at: self.started_at };
        let mut known = vec![first];
        known.extend(self.members.iter().filter(|member| **member != first));
        known
    }
}

/// The background processes of every chat, kept in `<dir>/processes.json`.
pub struct Processes {
    pub(crate) dir: PathBuf,
    pub(crate) launcher: Arc<dyn Launcher>,
    entries: Mutex<Vec<Entry>>,
    pub(crate) http: reqwest::Client,
    /// The chat whose list changed: started, stopped, or found ended.
    changes: tokio::sync::broadcast::Sender<SessionId>,
    /// The looks after a stop, and the gap between them.
    checks: (u32, Duration),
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
        for entry in entries.iter_mut().filter(|entry| !entry.ended) {
            entry.members = launcher.members(entry.pid, &entry.known());
            entry.ended = entry.members.is_empty() && !entry.url.as_deref().is_some_and(port_open);
        }
        let processes = Self {
            dir,
            launcher,
            entries: Mutex::new(entries),
            http: reqwest::Client::new(),
            changes: tokio::sync::broadcast::channel(16).0,
            checks: (STOP_CHECKS, STOP_CHECK_GAP),
        };
        processes.save();
        processes
    }

    /// The chats whose process list changed, as they change.
    #[must_use]
    pub fn subscribe(&self) -> tokio::sync::broadcast::Receiver<SessionId> {
        self.changes.subscribe()
    }

    fn changed(&self, session: SessionId) {
        // No one listening is fine: the list is read again when it is opened.
        let _ = self.changes.send(session);
    }

    #[cfg(test)]
    pub(crate) fn with_checks(mut self, checks: u32, gap: Duration) -> Self {
        self.checks = (checks, gap);
        self
    }

    /// The live members of an entry's tree.
    fn alive(&self, entry: &Entry) -> Vec<Member> {
        self.launcher.members(entry.pid, &entry.known())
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

    /// Every process of a chat, newest first, with whether it still runs: ended only when no
    /// member of its tree lives and its address, if it has one, refuses a connection.
    #[must_use]
    pub fn of(&self, session: SessionId) -> Vec<Entry> {
        let mut ended = Vec::new();
        let mut moved = false;
        let list: Vec<Entry> = {
            let mut entries = self.lock();
            for entry in entries.iter_mut().filter(|entry| !entry.ended) {
                let members = self.alive(entry);
                moved |= members != entry.members;
                entry.members = members;
                if entry.members.is_empty() && !entry.url.as_deref().is_some_and(port_open) {
                    entry.ended = true;
                    ended.push(entry.session);
                }
            }
            entries.iter().rev().filter(|entry| entry.session == session).cloned().collect()
        };
        if moved || !ended.is_empty() {
            self.save();
        }
        for chat in ended {
            self.changed(chat);
        }
        list
    }

    pub(crate) fn find(&self, session: SessionId, id: &str) -> Option<Entry> {
        self.of(session).into_iter().find(|entry| entry.id == id)
    }

    /// Stops a process of this chat and everything it started, then looks: it is ended only
    /// when no member lives and its address refuses a connection. Blocks for up to a few seconds.
    ///
    /// # Errors
    ///
    /// When there is no such process, it could not be stopped, or something of it still runs
    /// (the error names what; the entry stays running).
    pub fn stop(&self, session: SessionId, id: &str) -> io::Result<Entry> {
        let entry = self
            .find(session, id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("no process {id} in this chat")))?;
        if entry.ended {
            return Ok(entry);
        }
        self.launcher.kill_tree(entry.pid, &entry.known())?;
        let (checks, gap) = self.checks;
        let mut left = (self.alive(&entry), false);
        for look in 0..checks.max(1) {
            left = (self.alive(&entry), entry.url.as_deref().is_some_and(port_open));
            if left.0.is_empty() && !left.1 {
                break;
            }
            if look + 1 < checks {
                std::thread::sleep(gap);
            }
        }
        let (members, open) = left;
        let done = members.is_empty() && !open;
        let mut entries = self.lock();
        let mut after = entry.clone();
        for known in entries.iter_mut().filter(|known| known.id == id) {
            known.ended = done;
            known.members.clone_from(&members);
            after = known.clone();
        }
        drop(entries);
        self.save();
        self.changed(session);
        if done {
            return Ok(after);
        }
        let pids: Vec<String> = members.iter().map(|member| member.pid.to_string()).collect();
        let what = match (pids.is_empty(), entry.url.as_deref().filter(|_| open)) {
            (false, Some(url)) => format!("pids {} are still alive and {url} still answers", pids.join(", ")),
            (false, None) => format!("pids {} are still alive", pids.join(", ")),
            (true, Some(url)) => format!("{url} still answers"),
            (true, None) => "it still runs".to_owned(),
        };
        Err(io::Error::other(format!("{} is still running: {what}", entry.name)))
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
        let session = entry.session;
        self.lock().push(entry);
        self.save();
        self.changed(session);
    }

    /// Whether anything of this entry's tree still runs.
    pub(crate) fn running(&self, entry: &Entry) -> bool {
        !self.alive(entry).is_empty()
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

/// Whether something accepts a connection at the host and port of `url` (a local address only:
/// a remote one is never taken as this process's).
fn port_open(url: &str) -> bool {
    use std::net::ToSocketAddrs;
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let (Some(host), Some(port)) = (parsed.host_str(), parsed.port_or_known_default()) else {
        return false;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if !matches!(host, "localhost" | "127.0.0.1" | "::1") {
        return false;
    }
    (host, port).to_socket_addrs().is_ok_and(|mut addresses| {
        addresses.any(|address| {
            std::net::TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok()
        })
    })
}

/// The line a tool result carries for each address it fetched, read by the "live" check.
#[must_use]
pub fn checked_line(url: &str, status: u16) -> String {
    format!("checked: {url} {status}")
}

/// The real launcher: Git Bash, detached from the server and out of its job, output to the log.
/// On Windows each process goes into a job of its own (not killed when closed: it is meant to
/// outlive the call and the server), held here while this server runs.
pub struct Detached {
    bash: PathBuf,
    env: Vec<(String, String)>,
    #[cfg(windows)]
    jobs: Mutex<std::collections::HashMap<u32, win32job::Job>>,
}

impl Detached {
    #[must_use]
    pub fn new(bash: PathBuf, env: Vec<(String, String)>) -> Self {
        Self {
            bash,
            env,
            #[cfg(windows)]
            jobs: Mutex::new(std::collections::HashMap::new()),
        }
    }
}

#[cfg(windows)]
const DETACHED_FLAGS: u32 = 0x0800_0000 | 0x0000_0200; // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

/// The start times of those of `pids` that run, by pid.
fn start_times(pids: &[u32]) -> std::collections::HashMap<u32, u64> {
    let list: Vec<sysinfo::Pid> = pids.iter().copied().map(sysinfo::Pid::from_u32).collect();
    let Ok(mut system) = sysinfo::System::new() else {
        return std::collections::HashMap::new();
    };
    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&list), true);
    pids.iter()
        .filter_map(|pid| Some((*pid, system.process(sysinfo::Pid::from_u32(*pid))?.start_time())))
        .collect()
}

/// `known` with only those whose pid still names the same process.
fn still_alive(known: &[Member]) -> Vec<Member> {
    let pids: Vec<u32> = known.iter().map(|member| member.pid).collect();
    let times = start_times(&pids);
    known
        .iter()
        .filter(|member| times.get(&member.pid) == Some(&member.started_at))
        .copied()
        .collect()
}

#[cfg(windows)]
fn taskkill(pid: u32) {
    let _ = std::process::Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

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
            use std::os::windows::io::AsRawHandle;
            use std::os::windows::process::CommandExt;
            // Out of the server's own job when it is in one, so the server ending does not end it.
            command.creation_flags(DETACHED_FLAGS | CREATE_BREAKAWAY_FROM_JOB);
            let child = match command.spawn() {
                Ok(child) => child,
                // A job that does not allow breaking away: started inside it, which still outlives the call.
                Err(failure) if failure.kind() == io::ErrorKind::PermissionDenied => {
                    command.creation_flags(DETACHED_FLAGS);
                    command.spawn()?
                }
                Err(failure) => return Err(failure),
            };
            // Its own job, at once: what it starts joins it and cannot leave, however the parent
            // links break. One started before this line is still found by taskkill on stop.
            match win32job::Job::create() {
                Ok(job) => match job.assign_process(child.as_raw_handle() as isize) {
                    Ok(()) => {
                        self.jobs.lock().unwrap_or_else(PoisonError::into_inner).insert(child.id(), job);
                    }
                    Err(error) => tracing::warn!(%error, pid = child.id(), "a background process could not be put in its job"),
                },
                Err(error) => tracing::warn!(%error, "a job for a background process could not be made"),
            }
            Ok(child.id())
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
            Ok(command.spawn()?.id())
        }
    }

    fn started_at(&self, pid: u32) -> Option<u64> {
        start_times(&[pid]).get(&pid).copied()
    }

    fn members(&self, pid: u32, known: &[Member]) -> Vec<Member> {
        let mut all = still_alive(known);
        #[cfg(windows)]
        {
            let pids: Vec<u32> = self
                .jobs
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&pid)
                .and_then(|job| job.query_process_id_list().ok())
                .unwrap_or_default()
                .into_iter()
                .filter_map(|pid| u32::try_from(pid).ok())
                .collect();
            for (pid, started_at) in start_times(&pids) {
                let member = Member { pid, started_at };
                if !all.contains(&member) {
                    all.push(member);
                }
            }
        }
        #[cfg(not(windows))]
        let _ = pid;
        all
    }

    fn kill_tree(&self, pid: u32, known: &[Member]) -> io::Result<()> {
        #[cfg(windows)]
        {
            let job = self.jobs.lock().unwrap_or_else(PoisonError::into_inner).remove(&pid);
            if let Some(job) = job {
                // Closing a job that kills on close ends every member: this is the only handle.
                let mut limits = win32job::ExtendedLimitInfo::new();
                limits.limit_kill_on_job_close();
                if let Err(error) = job.set_extended_limit_info(&limits) {
                    tracing::warn!(%error, pid, "a background process's job could not be ended; killing its members");
                    for member in job.query_process_id_list().unwrap_or_default() {
                        if let Ok(member) = u32::try_from(member) {
                            taskkill(member);
                        }
                    }
                }
                drop(job);
            }
            // A restarted server holds no job: its members as last seen, and what got out first.
            for member in still_alive(known) {
                taskkill(member.pid);
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = known;
            let status = std::process::Command::new("kill").args(["-TERM", &format!("-{pid}")]).status()?;
            if status.success() {
                Ok(())
            } else {
                Err(io::Error::other(format!("the process {pid} could not be stopped")))
            }
        }
    }
}
