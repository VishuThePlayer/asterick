//! The tools for processes that outlive their call (`start_process`, `process_status`,
//! `stop_process`) and `check_url`. The registry and the launcher live in `crate::processes`.

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolCtx, ToolError, ToolOutput};
use crate::chat::{Action, Permit, Refused};
use crate::model::ToolSpec;
use crate::processes::{Entry, Processes, URL_TIMEOUT, checked_line, fetchable};

/// How long `start_process` waits for its ready sign when none is given.
const READY_DEFAULT_S: u64 = 20;
const READY_MAX_S: u64 = 120;
/// The lines of the log a status or a not-ready answer shows.
const TAIL_LINES: usize = 40;

fn error(text: impl std::fmt::Display) -> ToolOutput {
    format!("error: {text}").into()
}

/// Asks him like `run_command` does. A refusal counts as a no.
async fn permit(ctx: &ToolCtx, line: &str) -> Result<Permit, ToolOutput> {
    match ctx.settle(Action::Command { line: line.to_owned() }).await {
        Ok(permit) => Ok(permit),
        Err(Refused::Rule(why)) => Err(ToolOutput {
            text: format!("error: not started, and it will not be: {why}"),
            denied: true,
            ..ToolOutput::default()
        }),
        Err(no) => Err(ToolOutput {
            text: format!("error: {no}"),
            denied: true,
            ..ToolOutput::default()
        }),
    }
}

/// `start_process`: a server, watcher or tunnel that keeps running after the call.
pub struct StartProcess(pub Arc<Processes>);

#[derive(Deserialize)]
struct StartArgs {
    command: String,
    name: String,
    ready_pattern: Option<String>,
    ready_url: Option<String>,
    ready_timeout_s: Option<u64>,
}

#[async_trait]
impl Tool for StartProcess {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "start_process",
            description: "Start a long-running command in the chat's working directory that keeps running after this call and after Asterick restarts: a dev server, a watcher, a tunnel. The user is asked first. It waits until `ready_pattern` (a regex) appears in its output or `ready_url` answers, and says exactly whether that happened. Its output goes to a log; use process_status to read it and stop_process to end it. Never say a URL is up unless a tool result shows it answered.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "The command line, such as `npm run dev`." },
                    "name": { "type": "string", "description": "A short name, such as `vite dev server`." },
                    "ready_pattern": { "type": "string", "description": "A regex its output shows once it is ready, such as `Local:`." },
                    "ready_url": { "type": "string", "description": "An address that answers once it is ready, such as `http://localhost:5173`." },
                    "ready_timeout_s": { "type": "integer", "minimum": 1, "maximum": READY_MAX_S, "description": "Seconds to wait for it to be ready; 20 when left out." }
                },
                "required": ["command", "name"]
            }),
        }
    }

    fn effect(&self) -> super::Effect {
        super::Effect::Run
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: StartArgs = serde_json::from_value(arguments)?;
        let Some(cwd) = ctx.workdir.clone() else {
            return Ok(error("no working directory is set for this chat; ask the user to pick one with the folder chip"));
        };
        let pattern = match args.ready_pattern.as_deref().map(regex::Regex::new).transpose() {
            Ok(pattern) => pattern,
            Err(bad) => return Ok(error(format!("ready_pattern is not a regex: {bad}"))),
        };
        if let Some(url) = &args.ready_url
            && !fetchable(url)
        {
            return Ok(error("ready_url must be on localhost, 127.0.0.1 or https"));
        }
        let permit = match permit(ctx, &args.command).await {
            Ok(permit) => permit,
            Err(refused) => return Ok(refused),
        };
        let processes = &self.0;
        let id = format!("p{}", uuid::Uuid::new_v4().simple().to_string().get(..8).unwrap_or("0"));
        let log = match processes.log_path(&id) {
            Ok(log) => log,
            Err(failure) => return Ok(error(format!("its log could not be made: {failure}"))),
        };
        let pid = match processes.launcher.start(&permit, &args.command, &cwd, &log) {
            Ok(pid) => pid,
            Err(failure) => return Ok(error(format!("it could not be started: {failure}"))),
        };
        let started_at = processes.launcher.started_at(pid).unwrap_or_default();
        let entry = Entry { id: id.clone(), session: ctx.session, name: args.name.clone(), command: args.command.clone(), cwd, pid, started_at, log, ended: false, url: None, members: Vec::new() };
        processes.register(entry.clone());
        let wait = Duration::from_secs(args.ready_timeout_s.unwrap_or(READY_DEFAULT_S).clamp(1, READY_MAX_S));
        let ready = ready(processes, &entry, pattern.as_ref(), args.ready_url.as_deref(), wait).await;
        let head = format!("started {} as {id} (pid {pid}); it keeps running after this call. Stop it with stop_process {{\"id\": \"{id}\"}}.", args.name);
        Ok(match ready {
            Ready::Yes(why) => format!("{head}\nready: {why}").into(),
            Ready::NoSign => format!("{head}\nno ready sign was asked for; read its output with process_status before saying it works.").into(),
            Ready::Exited => format!("{head}\nit exited before it was ready; last lines:\n{}", Processes::tail(&entry, TAIL_LINES)).into(),
            Ready::Late => format!("{head}\nnot ready after {} s; last lines:\n{}", wait.as_secs(), Processes::tail(&entry, TAIL_LINES)).into(),
        })
    }
}

enum Ready {
    Yes(String),
    NoSign,
    Exited,
    Late,
}

/// Waits for the pattern in the log, or the URL to answer 2xx or 3xx, until `wait` runs out.
async fn ready(processes: &Processes, entry: &Entry, pattern: Option<&regex::Regex>, url: Option<&str>, wait: Duration) -> Ready {
    if pattern.is_none() && url.is_none() {
        return Ready::NoSign;
    }
    let until = tokio::time::Instant::now() + wait;
    loop {
        if let Some(pattern) = pattern
            && let Some(found) = pattern.find(&Processes::tail(entry, 200))
        {
            return Ready::Yes(format!("its output shows {:?}", found.as_str()));
        }
        if let Some(url) = url
            && let Some(status) = processes.answers(url).await
            && (200..400).contains(&status)
        {
            processes.set_url(&entry.id, url);
            return Ready::Yes(format!("{url} answered {status}\n{}", checked_line(url, status)));
        }
        if !processes.running(entry) {
            return Ready::Exited;
        }
        if tokio::time::Instant::now() >= until {
            return Ready::Late;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[derive(Deserialize)]
struct IdArgs {
    id: String,
}

/// `process_status`: whether a background process runs, for how long, and its last lines.
pub struct ProcessStatus(pub Arc<Processes>);

#[async_trait]
impl Tool for ProcessStatus {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "process_status",
            description: "Whether a process started with start_process still runs, for how long, and the last 40 lines of its output.",
            parameters: json!({ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }),
        }
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let IdArgs { id } = serde_json::from_value(arguments)?;
        let Some(entry) = self.0.find(ctx.session, &id) else {
            return Ok(error(format!("no process {id} in this chat")));
        };
        let now = u64::try_from(chrono::Utc::now().timestamp()).unwrap_or_default();
        let state = if entry.ended { "ended".to_owned() } else { format!("running for {} s", now.saturating_sub(entry.started_at)) };
        Ok(format!("{} ({id}, pid {}): {state}\nlast lines:\n{}", entry.name, entry.pid, Processes::tail(&entry, TAIL_LINES)).into())
    }
}

/// `stop_process`: ends a background process and everything it started.
pub struct StopProcess(pub Arc<Processes>);

#[async_trait]
impl Tool for StopProcess {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "stop_process",
            description: "Stop a process started with start_process, and everything it started. It says stopped only once nothing of it runs and its address refuses connections; otherwise it names what still runs.",
            parameters: json!({ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }),
        }
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let IdArgs { id } = serde_json::from_value(arguments)?;
        let processes = Arc::clone(&self.0);
        let session = ctx.session;
        let asked = id.clone();
        // Stopping looks for a few seconds whether anything of it still runs.
        let stopped = tokio::task::spawn_blocking(move || processes.stop(session, &asked))
            .await
            .unwrap_or_else(|failure| Err(std::io::Error::other(failure)));
        Ok(match stopped {
            Ok(entry) => format!("stopped {} ({id}): nothing of it runs and its address, if any, refuses connections", entry.name).into(),
            Err(failure) => error(format!("{failure}; it was NOT stopped, do not say it was")),
        })
    }
}

/// `check_url`: one GET to this machine or an https address, to see whether it is up.
pub struct CheckUrl(pub Arc<Processes>);

#[derive(Deserialize)]
struct UrlArgs {
    url: String,
}

#[async_trait]
impl Tool for CheckUrl {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "check_url",
            description: "Fetch a URL once (GET, 5 s) and say its status and first 200 bytes: localhost, 127.0.0.1 or https only. Use it before saying a server or page is up; never say a URL is live unless a tool result shows it answered.",
            parameters: json!({ "type": "object", "properties": { "url": { "type": "string" } }, "required": ["url"] }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let UrlArgs { url } = serde_json::from_value(arguments)?;
        if !fetchable(&url) {
            return Ok(error("only localhost, 127.0.0.1 or https addresses are checked"));
        }
        let response = match self.0.http.get(&url).timeout(URL_TIMEOUT).send().await {
            Ok(response) => response,
            Err(failure) => return Ok(error(format!("{url} did not answer: {failure}"))),
        };
        let status = response.status().as_u16();
        let body = response.bytes().await.unwrap_or_default();
        let head = String::from_utf8_lossy(&body[..body.len().min(200)]).into_owned();
        Ok(format!("{url} answered {status}\n{}\n{head}", checked_line(&url, status)).into())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use super::*;
    use crate::processes::Launcher;
    use crate::store::SessionId;

    /// Starts nothing: writes what the "process" prints into its log, and keeps a table of live pids.
    struct Fake {
        next: AtomicU32,
        print: String,
        alive: Mutex<Vec<(u32, u64)>>,
        /// Its kill says Ok and kills nothing, as `taskkill /T` did on a broken parent chain.
        stubborn: Mutex<bool>,
    }

    impl Fake {
        fn new(print: &str) -> Arc<Self> {
            Arc::new(Self { next: AtomicU32::new(100), print: print.to_owned(), alive: Mutex::new(Vec::new()), stubborn: Mutex::new(false) })
        }
    }

    impl Launcher for Fake {
        fn start(&self, _: &Permit, _: &str, _: &Path, log: &Path) -> io::Result<u32> {
            std::fs::write(log, &self.print)?;
            let pid = self.next.fetch_add(1, Ordering::SeqCst);
            self.alive.lock().unwrap().push((pid, 1_000 + u64::from(pid)));
            Ok(pid)
        }
        fn started_at(&self, pid: u32) -> Option<u64> {
            self.alive.lock().unwrap().iter().find(|(known, _)| *known == pid).map(|(_, at)| *at)
        }
        fn kill_tree(&self, pid: u32, _: &[crate::processes::Member]) -> io::Result<()> {
            if !*self.stubborn.lock().unwrap() {
                self.alive.lock().unwrap().retain(|(known, _)| *known != pid);
            }
            Ok(())
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asterick-processes-{name}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct Allow;

    #[async_trait]
    impl crate::chat::Gate for Allow {
        async fn settle(&self, _: &ToolCtx, action: Action) -> Result<crate::chat::Permit, Refused> {
            Ok(crate::chat::Permit::for_test(action))
        }
    }

    fn ctx(dir: &Path) -> ToolCtx {
        let (mut ctx, _events) = ToolCtx::for_test(Some(dir.to_path_buf()));
        ctx.gate = Arc::new(Allow);
        ctx
    }

    #[tokio::test]
    async fn a_process_is_ready_by_its_pattern_and_is_stopped() {
        let dir = scratch("pattern");
        let fake = Fake::new("vite v7\n  Local:   http://localhost:5173/\n");
        let processes = Arc::new(Processes::open(dir.join("data"), fake.clone()));
        let tool = StartProcess(Arc::clone(&processes));
        let args = json!({"command": "npm run dev", "name": "vite", "ready_pattern": "Local:"});
        let out = tool.call_in(&ctx(&dir), args).await.unwrap();
        assert!(out.text.contains("ready: its output shows \"Local:\""), "{}", out.text);
        let session = ctx(&dir).session;
        let [entry] = processes.of(session).try_into().unwrap();
        assert!(!entry.ended);
        processes.stop(session, &entry.id).unwrap();
        assert!(processes.of(session)[0].ended);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn not_ready_says_so_with_the_last_lines() {
        let dir = scratch("late");
        let processes = Arc::new(Processes::open(dir.join("data"), Fake::new("starting...\n")));
        let args = json!({"command": "npm run dev", "name": "vite", "ready_pattern": "never", "ready_timeout_s": 2});
        let out = StartProcess(processes).call_in(&ctx(&dir), args).await.unwrap();
        assert!(out.text.contains("not ready after 2 s; last lines:\nstarting..."), "{}", out.text);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_registry_survives_a_reload_and_a_reused_pid_is_not_adopted() {
        let dir = scratch("reload");
        let fake = Fake::new("");
        let processes = Processes::open(dir.clone(), fake.clone());
        let session: SessionId = serde_json::from_value(json!(1)).unwrap();
        let log = dir.join("a.log");
        let pid = fake.start(&Permit::for_test(Action::Command { line: "x".into() }), "x", &dir, &log).unwrap();
        let entry = |id: &str, pid: u32, started_at: u64| Entry { id: id.into(), session, name: id.into(), command: "x".into(), cwd: dir.clone(), pid, started_at, log: log.clone(), ended: false, url: None, members: Vec::new() };
        processes.register(entry("live", pid, fake.started_at(pid).unwrap()));
        // The same pid, but it started at another time: another process now has it.
        processes.register(entry("reused", pid, 1));
        let again = Processes::open(dir.clone(), fake);
        let list = again.of(session);
        assert_eq!(list.iter().map(|entry| (entry.id.as_str(), entry.ended)).collect::<Vec<_>>(), [("reused", true), ("live", false)]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_stop_that_leaves_a_member_alive_fails_and_the_process_stays_running() {
        let dir = scratch("stubborn");
        let fake = Fake::new("ready\n");
        let processes = Arc::new(Processes::open(dir.join("data"), fake.clone()).with_checks(2, Duration::from_millis(1)));
        let args = json!({"command": "npm run dev", "name": "vite", "ready_pattern": "ready"});
        StartProcess(Arc::clone(&processes)).call_in(&ctx(&dir), args).await.unwrap();
        let session = ctx(&dir).session;
        let [entry] = processes.of(session).try_into().unwrap();
        *fake.stubborn.lock().unwrap() = true;
        let mut changes = processes.subscribe();
        let failure = processes.stop(session, &entry.id).unwrap_err();
        assert!(failure.to_string().contains(&format!("pids {} are still alive", entry.pid)), "{failure}");
        assert!(!processes.of(session)[0].ended);
        assert_eq!(changes.try_recv().unwrap(), session);
        let out = StopProcess(Arc::clone(&processes)).call_in(&ctx(&dir), json!({ "id": entry.id })).await.unwrap();
        assert!(out.text.contains("NOT stopped"), "{}", out.text);
        *fake.stubborn.lock().unwrap() = false;
        processes.stop(session, &entry.id).unwrap();
        assert!(processes.of(session)[0].ended);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The live case of the after-retest: Git Bash `exec`s into a listener, which breaks the
    /// parent link `taskkill /T` follows. The job still ends it, and the port refuses after.
    #[cfg(windows)]
    #[tokio::test]
    async fn stop_ends_an_execed_listener_and_its_port_refuses() {
        let bash = PathBuf::from(crate::tools::spawn::GIT_BASH);
        if !bash.exists() {
            return;
        }
        let dir = scratch("listener");
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        std::fs::write(dir.join("listen.js"), format!("require('http').createServer((q, r) => r.end('ok')).listen({port}, '127.0.0.1')")).unwrap();
        let launcher = Arc::new(crate::processes::Detached::new(bash, std::env::vars().collect()));
        let processes = Arc::new(Processes::open(dir.join("data"), launcher));
        let line = "exec bash -c 'exec node listen.js'";
        let url = format!("http://127.0.0.1:{port}/");
        let args = json!({"command": line, "name": "listener", "ready_url": url, "ready_timeout_s": 20});
        let out = StartProcess(Arc::clone(&processes)).call_in(&ctx(&dir), args).await.unwrap();
        if !out.text.contains("answered 200") {
            // No node on this machine: nothing to stop.
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        let session = ctx(&dir).session;
        let [entry] = processes.of(session).try_into().unwrap();
        let stopped = tokio::task::spawn_blocking({
            let processes = Arc::clone(&processes);
            move || processes.stop(session, &entry.id)
        })
        .await
        .unwrap();
        assert!(stopped.is_ok(), "{stopped:?}");
        assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err());
        assert!(processes.of(session)[0].ended);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_this_machine_and_https_are_fetched() {
        assert!(fetchable("http://localhost:5173/"));
        assert!(fetchable("http://127.0.0.1:8080"));
        assert!(fetchable("https://example.trycloudflare.com"));
        assert!(!fetchable("http://example.com"));
        assert!(!fetchable("file:///C:/x"));
    }
}
