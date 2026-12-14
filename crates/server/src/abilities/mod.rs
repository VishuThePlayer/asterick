//! The abilities the server mounts, and the agents built from them. Every agent is made here:
//! the core tools, plus the tools its ability brings.

mod jobs;
mod x;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::bail;
use asterick_core::ability::{Ability, Audience, Harness};
use asterick_core::agent::Agent;
use asterick_core::bridge::BridgeClient;
use asterick_core::chat::{PathKey, Permissions, SystemClock, key_of};
use asterick_core::context::Budget;
use asterick_core::engine::authors::Schedule;
use asterick_core::model::ModelClient;
use asterick_core::prompt::Prompt;
use asterick_core::skills::{SkillLibrary, SkillRoot};
use asterick_core::store::{OwnHandle, Store, StoreError};
use asterick_core::tasks::Handler;
use asterick_core::tools::{
    CheckUrl, Detached, EditFile, Glob, Grep, ListDir, ProcessStatus, Processes, ProjectActivity,
    ProjectsList, ProposePlan, ReadFile, ReadSkill, ReadWebPage, RunCommand, Shell, Spawner,
    StartProcess, StopProcess, Stops, TasksList, Tool, ToolRegistry, WebSearch, WriteFile,
};
use tokio::sync::Notify;

use crate::config::Config;

use jobs::JobsAbility;
use x::XAbility;

struct Claim {
    ability: Arc<dyn Ability>,
    session_kind: Option<&'static str>,
    agent: Option<Arc<Agent>>,
}

pub struct Abilities {
    harness: Harness,
    chat: Arc<Agent>,
    mounted: Vec<Claim>,
    /// The chat gate, for the routes that answer its questions; set by `mount`.
    pub permissions: Option<Arc<Permissions>>,
    /// The chat's running commands, for the terminal pane's Stop.
    pub stops: Arc<Stops>,
}

/// What the abilities are built on.
pub struct Services {
    pub model: Arc<dyn ModelClient>,
    pub store: Store,
    pub bridge: BridgeClient,
    pub http: reqwest::Client,
    /// Set for a dry run (`[autopilot] dry_run`): the hands that never call Comma.
    pub dry: Option<asterick_core::autopilot::DryHands>,
}

/// The abilities the configuration enables, with what the server needs besides them.
pub struct Mounted {
    pub abilities: Arc<Abilities>,
    pub skills: Arc<SkillLibrary>,
    /// Wakes the checker that looks for posts the user sent to X.
    pub checker: Arc<Notify>,
}

/// Builds every enabled ability, the skill library they share and the agents on top of them.
pub fn mount(
    config: &Config,
    handle: &OwnHandle,
    schedule: Schedule,
    services: Services,
) -> anyhow::Result<Mounted> {
    let x = XAbility::new(config, handle.clone(), schedule)?.dry(services.dry);
    let checker = x.checker();
    let mut enabled: Vec<Arc<dyn Ability>> = Vec::new();
    if config.abilities.includes("x") {
        enabled.push(Arc::new(x));
    }
    if config.abilities.includes("jobs") {
        enabled.push(Arc::new(JobsAbility::new(config.jobs.skills_dir.clone())));
    }
    let skills = Arc::new(SkillLibrary::open(skill_roots(
        &config.skills.dir,
        &enabled,
    )));
    let undo = undo_dir(config);
    let clone_root = key_of(&config.projects.clone_root).ok();
    let data_dir_name = std::path::absolute(&config.database)
        .ok()
        .and_then(|database| {
            database
                .parent()
                .and_then(Path::file_name)
                .map(|name| name.to_string_lossy().into_owned())
        });
    let permissions = Arc::new(
        Permissions::new(
            services.store.clone(),
            Arc::new(SystemClock),
            own_data(config),
            clone_root,
            undo.clone(),
        )
        .with_server(config.bind.port(), data_dir_name),
    );
    let spawner = Arc::new(shell(config));
    let images = chat_images(config, &services.store, &services.http);
    let harness = Harness {
        model: services.model,
        store: services.store,
        bridge: services.bridge,
        http: services.http,
        skills: Arc::clone(&skills),
        budget: Budget {
            window: config.model.window,
            output: config.model.output,
        },
        max_steps: config.model.max_steps,
        gate: permissions.clone(),
        images,
        undo: undo.clone(),
        processes: Some(Arc::new(Processes::open(
            undo.parent().map_or_else(|| PathBuf::from("data"), Path::to_path_buf).join("processes"),
            Arc::new(Detached::new(spawner.bash().to_path_buf(), spawner.child_env())),
        ))),
    };
    let mut abilities = Abilities::build(
        harness,
        config.system_prompt.clone(),
        enabled,
        &undo,
        spawner,
    )?;
    abilities.permissions = Some(permissions);
    Ok(Mounted {
        abilities: Arc::new(abilities),
        skills,
        checker,
    })
}

/// Asterick's own data, which a chat never reads or changes: the database's folder (with the
/// grants and the undo copies), and the config and data folder of the checkout it runs from.
fn own_data(config: &Config) -> Vec<PathKey> {
    let database =
        std::path::absolute(&config.database).unwrap_or_else(|_| config.database.clone());
    let folder = database.parent().map(Path::to_path_buf).unwrap_or_default();
    let here = std::path::absolute(".").unwrap_or_default();
    [
        folder,
        database,
        here.join("asterick.toml"),
        here.join("data"),
    ]
    .iter()
    .filter(|path| !path.as_os_str().is_empty())
    .filter_map(|path| key_of(path).ok())
    .collect()
}

/// The bash `run_command` runs in, told every key's name and value so none reaches the child.
fn shell(config: &Config) -> Shell {
    let providers = &config.providers;
    let mut key_envs: Vec<String> = [&providers.gemini, &providers.groq, &providers.openrouter]
        .into_iter()
        .flat_map(asterick_core::providers::CloudConfig::envs)
        .chain(config.model.api_key_env.clone())
        .collect();
    key_envs.sort();
    key_envs.dedup();
    let keys = config.provider_keys();
    let key_values = [&keys.gemini, &keys.groq, &keys.openrouter]
        .into_iter()
        .flatten()
        .map(|key| key.value.clone())
        .chain(config.model.api_key().ok().flatten())
        .collect();
    Shell::new(config.chat.shell.clone(), key_envs, key_values)
}

/// Where the content before each chat edit is kept for his Undo button.
fn undo_dir(config: &Config) -> PathBuf {
    let database =
        std::path::absolute(&config.database).unwrap_or_else(|_| config.database.clone());
    database
        .parent()
        .map_or_else(|| PathBuf::from("data"), Path::to_path_buf)
        .join("chat-undo")
}

/// The skill folders: the repository's own, then each ability's.
pub fn skill_roots(core_dir: &Path, abilities: &[Arc<dyn Ability>]) -> Vec<SkillRoot> {
    let mut roots = vec![SkillRoot {
        dir: core_dir.to_path_buf(),
        ability: "core",
        flat_only: false,
    }];
    roots.extend(abilities.iter().filter_map(|ability| {
        let manifest = ability.manifest();
        manifest.skill_root.map(|dir| SkillRoot {
            dir,
            ability: manifest.id,
            // The job engine reads its folder flat, so a folder skill there would be invisible to it.
            flat_only: true,
        })
    }));
    roots
}

impl Abilities {
    /// A duplicate tool name in one agent fails start-up.
    pub fn build(
        harness: Harness,
        chat_prompt: String,
        abilities: Vec<Arc<dyn Ability>>,
        undo: &Path,
        spawner: Arc<dyn Spawner>,
    ) -> anyhow::Result<Self> {
        let stops = Arc::new(Stops::default());
        let tools: Vec<_> = abilities
            .iter()
            .map(|ability| ability.tools(&harness))
            .collect();

        let chat_tools = tools
            .iter()
            .flatten()
            .filter(|(audience, _)| *audience != Audience::Workspace)
            .map(|(_, tool)| Arc::clone(tool))
            .chain(chat_only(&harness, undo, spawner, &stops));
        let chat = agent(&harness, chat_prompt, None, chat_tools)?;

        let mut mounted = Vec::new();
        for (ability, tools) in abilities.into_iter().zip(&tools) {
            let manifest = ability.manifest();
            let agent = ability
                .prompt()
                .map(|prompt| {
                    let own_tools = tools
                        .iter()
                        .filter(|(audience, _)| *audience != Audience::Chat)
                        .map(|(_, tool)| Arc::clone(tool));
                    agent(&harness, prompt, Some(manifest.id), own_tools)
                })
                .transpose()?;
            mounted.push(Claim {
                session_kind: manifest.session_kind,
                ability,
                agent,
            });
        }
        Ok(Self {
            harness,
            chat,
            mounted,
            permissions: None,
            stops,
        })
    }

    /// The chat's background processes, when they are offered.
    #[must_use]
    pub fn processes(&self) -> Option<&Arc<Processes>> {
        self.harness.processes.as_ref()
    }

    pub fn chat(&self) -> &Arc<Agent> {
        &self.chat
    }

    /// The agent for a session kind: an ability's when one claims it, otherwise the chat's.
    pub fn for_kind(&self, kind: &str) -> &Arc<Agent> {
        self.claimed(kind)
            .and_then(|mounted| mounted.agent.as_ref())
            .unwrap_or(&self.chat)
    }

    /// The note sent last in a run: the ability's brief, then the Now building line.
    pub async fn note(&self, kind: &str) -> Result<String, StoreError> {
        let mut parts = Vec::new();
        if let Some(mounted) = self.claimed(kind) {
            parts.push(mounted.ability.brief(&self.harness).await?);
        }
        let store = &self.harness.store;
        let never = store.never_mention().await?;
        if let Some(note) = store
            .now_building()
            .await?
            .filter(|note| never.find(note).is_none())
        {
            parts.push(format!("Now building: {note}"));
        }
        parts.retain(|part| !part.is_empty());
        Ok(parts.join("\n"))
    }

    /// Every kind of task the mounted abilities run.
    pub fn task_handlers(&self) -> Vec<Arc<dyn Handler>> {
        self.mounted
            .iter()
            .flat_map(|mounted| mounted.ability.tasks(&self.harness))
            .collect()
    }

    pub fn spawn_loops(&self) {
        for mounted in &self.mounted {
            for background in mounted.ability.loops(&self.harness) {
                tracing::debug!(name = background.name, "starting loop");
                tokio::spawn(background.run);
            }
        }
    }

    fn claimed(&self, kind: &str) -> Option<&Claim> {
        self.mounted
            .iter()
            .find(|mounted| mounted.session_kind == Some(kind))
    }
}

/// The general chat's own tools: the working directory's files, which it edits only through the
/// gate, its commands, which always ask, Plan mode's plan, and Asterick's tasks.
fn chat_only(
    harness: &Harness,
    undo: &Path,
    spawner: Arc<dyn Spawner>,
    stops: &Arc<Stops>,
) -> Vec<Arc<dyn Tool>> {
    let mut tools: Vec<Arc<dyn Tool>> = vec![
        Arc::new(RunCommand::new(spawner, Arc::clone(stops))),
        Arc::new(ProposePlan),
        Arc::new(EditFile::new(undo.to_path_buf())),
        Arc::new(WriteFile::new(undo.to_path_buf())),
        Arc::new(ReadFile),
        Arc::new(ListDir),
        Arc::new(Glob),
        Arc::new(Grep),
        Arc::new(TasksList::new(harness.store.clone())),
    ];
    // Offered only when the image route has a step that can draw.
    if let Some(images) = &harness.images {
        tools.push(Arc::new(asterick_core::tools::GenerateImage::new(
            Arc::clone(images),
        )));
    }
    // Servers, watchers and tunnels that outlive the call, and a check that a URL answers.
    if let Some(processes) = &harness.processes {
        tools.push(Arc::new(StartProcess(Arc::clone(processes))));
        tools.push(Arc::new(ProcessStatus(Arc::clone(processes))));
        tools.push(Arc::new(StopProcess(Arc::clone(processes))));
        tools.push(Arc::new(CheckUrl(Arc::clone(processes))));
    }
    tools
}

/// An agent with the core tools and `own` ones.
fn agent(
    harness: &Harness,
    prompt: String,
    ability: Option<&'static str>,
    own: impl Iterator<Item = Arc<dyn Tool>>,
) -> anyhow::Result<Arc<Agent>> {
    let core: [Arc<dyn Tool>; 5] = [
        Arc::new(WebSearch::new(harness.bridge.clone())),
        Arc::new(ReadWebPage::new(harness.bridge.clone())),
        Arc::new(ReadSkill::new(harness.skills.clone(), ability)),
        Arc::new(ProjectsList::new(harness.store.clone())),
        Arc::new(ProjectActivity::new(harness.store.clone())),
    ];
    let mut registry = ToolRegistry::default();
    let mut names = BTreeSet::new();
    for tool in core.into_iter().chain(own) {
        let name = tool.spec().name;
        if !names.insert(name) {
            bail!("two tools are named {name}");
        }
        registry.register(tool);
    }
    Ok(Arc::new(Agent {
        model: harness.model.clone(),
        tools: registry,
        store: harness.store.clone(),
        prompt: Prompt::new(prompt, Arc::clone(&harness.skills), ability),
        budget: harness.budget,
        max_steps: harness.max_steps,
        gate: Arc::clone(&harness.gate),
        images: harness.images.clone(),
        undo: harness.undo.clone(),
    }))
}

/// Pictures in chat, on the first step of the image route that draws: straight through the bridge
/// for `comma:gemini-web` (through Relay with `[neon] via = "relay"`) and for AI Studio's
/// `comma:aistudio:gemini-nano-banana-3` or `comma:aistudio:gemini-3.1-flash-image` (Relay has
/// no AI Studio), through Relay for `relay:gemini-web`; none when the route has no such step (the
/// tool is then not offered and the chip says why).
pub fn chat_images(
    config: &Config,
    store: &asterick_core::store::Store,
    http: &reqwest::Client,
) -> Option<Arc<asterick_core::images::ChatImages>> {
    use asterick_core::model::Purpose;
    use asterick_core::providers::comma::CommaImages;
    use asterick_core::providers::image::{ImageClient, RelayImages};
    use asterick_core::providers::{NeonVia, Provider, Site};
    let routes = config.routing.resolve_with(config.providers.privacy).ok()?;
    let step = routes.get(&Purpose::Image)?.iter().find(|step| step.draws())?;
    let site = step.site()?;
    let relay = &config.providers.relay;
    let direct = step.provider == Provider::Comma
        && (site == Site::AiStudio || config.neon.via == NeonVia::Comma);
    let client: Arc<dyn ImageClient> = if direct {
        Arc::new(CommaImages::new(http.clone(), &config.neon, site, &step.model))
    } else {
        Arc::new(RelayImages::new(
            http.clone(),
            &relay.base_url,
            &relay.caller,
            &step.model,
        ))
    };
    let database =
        std::path::absolute(&config.database).unwrap_or_else(|_| config.database.clone());
    let dir = database
        .parent()
        .map_or_else(|| PathBuf::from("data"), Path::to_path_buf)
        .join("chat-images");
    Some(Arc::new(asterick_core::images::ChatImages::new(
        dir,
        client,
        store.clone(),
        &format!("{}:{}", step.provider.as_str(), step.model),
    )))
}

#[cfg(test)]
mod tests {
    use asterick_core::bridge::BridgeClient;
    use asterick_core::context::{Budget, estimate_chars};
    use asterick_core::engine::authors::Schedule;
    use asterick_core::model::{ChatRequest, ChatStream, ModelClient, ModelError};
    use asterick_core::skills::SkillLibrary;
    use asterick_core::store::{OwnHandle, Store};
    use async_trait::async_trait;
    use chrono::{FixedOffset, NaiveTime, TimeDelta};

    use asterick_core::chat::Mode;
    use asterick_core::tools::Effect;

    use super::*;

    struct NoModel;

    #[async_trait]
    impl ModelClient for NoModel {
        async fn chat(&self, _request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            Err(ModelError::Status {
                status: 500,
                body: "no model in tests".into(),
            })
        }
    }

    /// The real configuration, prompts and skill folders, with a model that never answers.
    fn built() -> (Abilities, Store) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut config = Config::load(&root.join("asterick.toml")).unwrap();
        // `XAbility::new` publishes the autopilot settings once per process (a `OnceLock` the app
        // tests' routes read), so they come from the fixed test copy, as `test_app`'s do: the
        // live file's (`auto_reply_any = true`) failed `the_safety_routes...` whenever this ran
        // first.
        config.autopilot = Config::load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src/testdata/asterick.toml"))
            .unwrap()
            .autopilot;
        let store = Store::open_in_memory().unwrap();
        let handle = OwnHandle::from(config.x.handle.as_str());
        let schedule = Schedule {
            cadence: TimeDelta::minutes(90),
            opens: NaiveTime::MIN,
            closes: NaiveTime::MIN,
            zone: FixedOffset::east_opt(0).unwrap(),
        };
        let abilities: Vec<Arc<dyn Ability>> = vec![
            Arc::new(XAbility::new(&config, handle, schedule).unwrap()),
            Arc::new(JobsAbility::new(root.join("jobs/skills"))),
        ];
        let http = reqwest::Client::new();
        let harness = Harness {
            model: Arc::new(NoModel),
            store: store.clone(),
            bridge: BridgeClient::new(http.clone(), "http://127.0.0.1:9/v1/comma/call"),
            http,
            skills: Arc::new(SkillLibrary::open(skill_roots(
                &root.join("skills"),
                &abilities,
            ))),
            budget: Budget {
                window: config.model.window,
                output: config.model.output,
            },
            max_steps: config.model.max_steps,
            gate: Arc::new(asterick_core::chat::Closed::default()),
            images: None,
            undo: PathBuf::from("data/chat-undo"),
            processes: None,
        };
        // Never run here: no test reaches a command.
        let spawner = Arc::new(Shell::new(PathBuf::from("bash"), Vec::new(), Vec::new()));
        let built = Abilities::build(
            harness,
            config.system_prompt,
            abilities,
            Path::new("data/chat-undo"),
            spawner,
        )
        .unwrap();
        (built, store)
    }

    fn tool_names(agent: &Agent) -> Vec<&'static str> {
        agent
            .tools
            .specs_for(Mode::Ask)
            .iter()
            .map(|spec| spec.name)
            .collect()
    }

    /// The image route set by hand to an AI Studio picture step draws there, and its rows name
    /// the whole step; an AI Studio chat model there draws nothing (the route is refused).
    #[test]
    fn an_aistudio_picture_step_on_the_image_route_draws() {
        use asterick_core::model::Purpose;
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/testdata/asterick.toml");
        let mut config = Config::load(&file).unwrap();
        let store = Store::open_in_memory().unwrap();
        let http = reqwest::Client::new();
        let base = config.routing.clone();
        let image_route = |step: &str| {
            base.overlaid(&std::collections::HashMap::from([(Purpose::Image, vec![step.to_owned()])]))
        };
        for step in ["comma:aistudio:gemini-nano-banana-3", "comma:aistudio:gemini-3.1-flash-image"] {
            config.routing = image_route(step);
            let images = chat_images(&config, &store, &http).unwrap();
            assert_eq!(images.model(), step);
        }
        config.routing = image_route("comma:gemini-web");
        assert_eq!(chat_images(&config, &store, &http).unwrap().model(), "comma:gemini-web");
        config.routing = image_route("comma:aistudio:gemini-4-neon");
        assert!(chat_images(&config, &store, &http).is_none());
    }

    /// Only the chat edits files and runs commands, through the gate; no agent has a tool that
    /// touches grants or modes.
    #[tokio::test]
    async fn only_the_chat_edits_or_runs_commands() {
        let (abilities, _) = built();
        for kind in ["chat", "x_manager"] {
            let agent = abilities.for_kind(kind);
            for name in tool_names(agent) {
                let effect = agent.tools.effect_of(name);
                let edits = kind == "chat" && matches!(name, "edit_file" | "write_file");
                let runs = kind == "chat" && name == "run_command";
                assert!(
                    matches!(effect, Some(Effect::Read | Effect::Change))
                        || (edits && effect == Some(Effect::Edit))
                        || (runs && effect == Some(Effect::Run)),
                    "{kind} has {name}, which is {effect:?}"
                );
                assert!(
                    !name.contains("permission")
                        && !name.contains("grant")
                        && !name.contains("mode"),
                    "{name}"
                );
            }
        }
    }

    #[tokio::test]
    async fn every_agent_has_today_s_tools_and_the_new_core_ones() {
        let (abilities, _) = built();
        assert_eq!(
            tool_names(abilities.chat()),
            [
                "edit_file",
                "glob",
                "grep",
                "list_dir",
                "project_activity",
                "projects_list",
                "read_file",
                "read_skill",
                "read_web_page",
                "run_command",
                "save_draft",
                "tasks_list",
                "web_search",
                "write_file",
                "x_drafts",
                "x_post_stats",
                "x_read_timeline",
                "x_status",
            ]
        );
        assert_eq!(
            tool_names(abilities.for_kind("x_manager")),
            [
                "project_activity",
                "projects_list",
                "read_skill",
                "read_web_page",
                "web_search",
                "x_draft_story",
                "x_drafts",
                "x_news_top",
                "x_post_stats",
                "x_read_timeline",
                "x_remember_rule",
            ]
        );
        assert!(Arc::ptr_eq(abilities.for_kind("chat"), abilities.chat()));
    }

    #[tokio::test]
    async fn the_x_manager_prompt_begins_with_its_own_text_and_lists_its_skills() {
        let (abilities, _) = built();
        let prompt = abilities.for_kind("x_manager").prompt.render();
        assert!(prompt.starts_with(asterick_core::xlab::X_MANAGER_PROMPT));
        assert!(prompt.contains("- build-in-public:"));
        assert!(!prompt.contains("greenhouse-apply"));
    }

    #[tokio::test]
    async fn chat_lists_every_skill_in_at_most_twelve_lines() {
        let (abilities, _) = built();
        let prompt = abilities.chat().prompt.render();
        let skills = prompt.lines().filter(|line| line.starts_with("- ")).count();
        assert_eq!(skills, 12, "{prompt}");
        assert!(prompt.contains("- greenhouse-apply:"));
    }

    /// What every request carries before the conversation: prompt, tool specs and the note.
    #[tokio::test]
    async fn the_fixed_cost_of_every_agent_stays_under_2500_tokens() {
        let (abilities, store) = built();
        store.set_now_building(&"x".repeat(200)).await.unwrap();
        for kind in ["chat", "x_manager"] {
            let agent = abilities.for_kind(kind);
            let specs = serde_json::to_string(&agent.tools.specs_for(Mode::Ask)).unwrap();
            let note = abilities.note(kind).await.unwrap();
            let chars = agent.prompt.render().chars().count() + specs.len() + note.chars().count();
            let tokens = estimate_chars(chars);
            assert!(
                tokens <= 2_500,
                "{kind} costs {tokens} tokens before the conversation"
            );
        }
    }

    #[tokio::test]
    async fn a_duplicate_tool_name_fails_start_up() {
        let store = Store::open_in_memory().unwrap();
        let http = reqwest::Client::new();
        let harness = Harness {
            model: Arc::new(NoModel),
            store: store.clone(),
            bridge: BridgeClient::new(http.clone(), "http://127.0.0.1:9/v1/comma/call"),
            http,
            skills: Arc::new(SkillLibrary::empty()),
            budget: Budget {
                window: 1_000,
                output: 100,
            },
            max_steps: 1,
            gate: Arc::new(asterick_core::chat::Closed::default()),
            images: None,
            undo: PathBuf::from("data/chat-undo"),
            processes: None,
        };
        let twice = [Arc::new(ProjectsList::new(store)) as Arc<dyn Tool>];
        assert!(agent(&harness, String::new(), None, twice.into_iter()).is_err());
    }
}
