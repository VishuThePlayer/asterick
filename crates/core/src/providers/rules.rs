//! The rules every route table is held to, whether it comes from `asterick.toml` at start or from
//! the app. [`validate`] takes the whole proposed table, because one rule crosses jobs: the second
//! reader must never be left with only the model that wrote the text.
//!
//! A violation blocks the write. A warning is shown and does not.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::config::{
    AiStudioConfig, AiStudioVia, Cap, HopSpec, PrivacyConfig, Provider, RoutingError, Site,
};
use super::strength;
use crate::model::Purpose;

/// Work whose text the second reader (`check`) reads afterwards.
pub const WRITERS: [Purpose; 4] = [
    Purpose::Reply,
    Purpose::Quote,
    Purpose::Post,
    Purpose::ShipLog,
];

/// Jobs whose route is fixed to the local model and takes no change from the app.
pub const LOCKED: [Purpose; 2] = [Purpose::PrivateChat, Purpose::Other];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Rule {
    BadStep,
    /// Claude Haiku, which is never a step.
    Haiku,
    Empty,
    PrivateOnCloud,
    Locked,
    NoVision,
    JudgeLocal,
    NoChecker,
    Duplicate,
    Unknown,
    CheckerLeads,
    PacedOnBusyJob,
    AllCapped,
    OneStep,
    /// Gemini web direct and through Relay on one route: the second is no real second try.
    SameComma,
    /// The second reader has no model as strong as the one that writes replies first.
    WeakJudge,
    /// An AI Studio picture model off the image route, or an AI Studio chat model on it.
    Pictures,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Violation {
    pub rule: Rule,
    pub job: Purpose,
    pub step: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Report {
    pub violations: Vec<Violation>,
    pub warnings: Vec<Violation>,
}

impl Report {
    #[must_use]
    pub fn passes(&self) -> bool {
        self.violations.is_empty()
    }
}

pub struct RuleContext<'a> {
    pub privacy: PrivacyConfig,
    /// The registry's step ids. `None` leaves the `Unknown` rule out (the file at start).
    pub known: Option<&'a HashSet<String>>,
    pub caps: &'a [Cap],
    /// The jobs that have, or would have, an app override.
    pub overridden: &'a [Purpose],
}

/// The job's name as the routing page shows it.
#[must_use]
pub fn title(job: Purpose) -> &'static str {
    match job {
        Purpose::Chat => "Chat",
        Purpose::Post => "Posts",
        Purpose::ShipLog => "Project posts",
        Purpose::Reply => "Replies",
        Purpose::Quote => "Quotes",
        Purpose::Learn => "Learning",
        Purpose::Study => "Voice study",
        Purpose::Check => "Second reader",
        Purpose::Judge => "Reviewer",
        Purpose::Vision => "Pictures",
        Purpose::Image => "Drawing",
        Purpose::PrivateChat => "Private chat",
        Purpose::Other => "Anything else",
    }
}

fn route(table: &HashMap<Purpose, Vec<String>>, job: Purpose) -> &[String] {
    table.get(&job).map_or(&[], Vec::as_slice)
}

/// Steps named twice on one route, once each, by job.
fn duplicates(table: &HashMap<Purpose, Vec<String>>) -> Vec<(Purpose, String)> {
    let mut found = Vec::new();
    for job in Purpose::ALL {
        let mut seen = HashSet::new();
        for step in route(table, job) {
            if !seen.insert(step.as_str()) && !found.contains(&(job, step.clone())) {
                found.push((job, step.clone()));
            }
        }
    }
    found
}

/// The reviewer's local step, if it has one.
fn judge_local(table: &HashMap<Purpose, Vec<String>>) -> Option<String> {
    route(table, Purpose::Judge)
        .iter()
        .find(|step| step.as_str() == "glm")
        .cloned()
}

/// Each writer step that would leave the second reader with no other model, with every writer
/// route that names it (in `WRITERS` order). The router skips the writer's own model on `check`,
/// so `check` minus that step must not be empty.
fn no_checker(table: &HashMap<Purpose, Vec<String>>) -> Vec<(Vec<Purpose>, String)> {
    let check = route(table, Purpose::Check);
    if check.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<(Vec<Purpose>, String)> = Vec::new();
    for writer in WRITERS {
        for step in route(table, writer) {
            if !check.iter().all(|reader| reader == step) {
                continue;
            }
            match found.iter_mut().find(|(_, seen)| seen == step) {
                Some((writers, _)) => writers.push(writer),
                None => found.push((vec![writer], step.clone())),
            }
        }
    }
    found
}

/// The writers of a `no_checker` step in words, the jobs the app changed first: "posts or replies".
fn writer_words(writers: &[Purpose], overridden: &[Purpose]) -> String {
    let mut ordered: Vec<Purpose> = writers
        .iter()
        .copied()
        .filter(|job| overridden.contains(job))
        .collect();
    ordered.extend(
        writers
            .iter()
            .copied()
            .filter(|job| !overridden.contains(job)),
    );
    ordered
        .iter()
        .map(|job| title(*job).to_lowercase())
        .collect::<Vec<_>>()
        .join(" or ")
}

/// The checks `asterick.toml` is held to at start beyond each step on its own: no step twice, no
/// local reviewer, and always a second reader that is not the writer.
pub(super) fn cross_checks(table: &HashMap<Purpose, Vec<String>>) -> Result<(), RoutingError> {
    if let Some((task, step)) = duplicates(table).into_iter().next() {
        return Err(RoutingError::Duplicate { task, step });
    }
    if let Some(step) = judge_local(table) {
        return Err(RoutingError::JudgeLocal(step));
    }
    if let Some((writers, step)) = no_checker(table).into_iter().next() {
        return Err(RoutingError::NoChecker {
            writer: writers[0],
            step,
        });
    }
    Ok(())
}

fn violation(rule: Rule, job: Purpose, step: Option<&str>, message: String) -> Violation {
    Violation {
        rule,
        job,
        step: step.map(str::to_owned),
        message,
    }
}

fn is_paced(step: &str) -> bool {
    step.starts_with("relay:gemini-web:")
        || step.starts_with("comma:gemini-web:")
        || step
            .parse::<HopSpec>()
            .is_ok_and(|spec| spec.site() == Some(Site::AiStudio))
}

/// What `[aistudio]` holds that will not do what it says, one line each. A word that is no value
/// at all (`via = "relay"`) already stops the file loading, as for `[neon]`.
#[must_use]
pub fn aistudio_warnings(config: &AiStudioConfig) -> Vec<String> {
    let mut out = Vec::new();
    if config.via == AiStudioVia::GeminiWeb {
        out.push("[aistudio] via = \"gemini-web\" is not read yet: AI Studio steps still go to AI Studio.".to_owned());
    }
    if config.timeout_seconds < 50 {
        out.push(format!(
            "[aistudio] timeout_seconds = {} is under 50: the bridge is given at least 40 s, so Asterick stops waiting first.",
            config.timeout_seconds
        ));
    } else if config.timeout_seconds > 910 {
        out.push(format!(
            "[aistudio] timeout_seconds = {} is over 910: the bridge allows a request 15 minutes at most.",
            config.timeout_seconds
        ));
    }
    if config.user > 9 {
        out.push(format!(
            "[aistudio] user = {} is past the tenth signed-in Google account (0 to 9).",
            config.user
        ));
    }
    if !config.root.is_absolute() {
        out.push(format!(
            "[aistudio] root = {:?} is not a full path; write the folder the projects live in, such as C:\\coding\\aistudio.",
            config.root.display().to_string()
        ));
    }
    out
}

/// Whether a step is Gemini web through Relay (`relay:gemini-web...`) or direct (`comma:...`).
fn gemini_web_via(step: &str) -> Option<bool> {
    if step.starts_with("comma:gemini-web") {
        Some(false)
    } else if step.starts_with("relay:gemini-web") {
        Some(true)
    } else {
        None
    }
}

/// A step read as one, or the violation that says why it is not: Claude Haiku by name.
fn parsed(job: Purpose, step: &str) -> Result<HopSpec, Violation> {
    step.parse::<HopSpec>().map_err(|error| match error {
        RoutingError::Haiku(_) => violation(
            Rule::Haiku,
            job,
            Some(step),
            format!(
                "{step} is Claude Haiku, which Asterick never uses. Choose Claude Sonnet or Claude Opus for {}.",
                title(job)
            ),
        ),
        _ => violation(
            Rule::BadStep,
            job,
            Some(step),
            format!("{step} is not a model step."),
        ),
    })
}

/// Every rule over the whole proposed table.
#[must_use]
#[allow(clippy::implicit_hasher, reason = "route tables are plain HashMaps")]
pub fn validate(table: &HashMap<Purpose, Vec<String>>, ctx: &RuleContext<'_>) -> Report {
    let mut report = Report::default();
    let bad = &mut report.violations;
    for job in Purpose::ALL {
        let name = title(job);
        let steps = route(table, job);
        if LOCKED.contains(&job) && ctx.overridden.contains(&job) {
            bad.push(violation(
                Rule::Locked,
                job,
                None,
                format!("{name} stays on this machine; its route is only the local model and cannot be changed here."),
            ));
        }
        if steps.is_empty() {
            bad.push(violation(
                Rule::Empty,
                job,
                None,
                format!("{name} needs at least one model."),
            ));
        }
        for step in steps {
            let spec = match parsed(job, step) {
                Ok(spec) => spec,
                Err(refused) => {
                    bad.push(refused);
                    continue;
                }
            };
            if spec.provider.is_cloud() && !job.may_leave(ctx.privacy) {
                bad.push(violation(
                    Rule::PrivateOnCloud,
                    job,
                    Some(step),
                    format!("{name} may not leave this machine, so it cannot use {step}."),
                ));
            }
            if job == Purpose::Vision && matches!(spec.provider, Provider::Glm | Provider::Groq) {
                bad.push(violation(
                    Rule::NoVision,
                    job,
                    Some(step),
                    format!("{step} cannot read pictures."),
                ));
            }
            if let Some(misplaced) = spec.misplaced(job, step) {
                let message = match misplaced {
                    RoutingError::PictureOnText { .. } => format!(
                        "{step} only draws pictures, so it belongs on {} alone, not {name}.",
                        title(Purpose::Image)
                    ),
                    _ => format!(
                        "{step} is an AI Studio chat model and draws nothing; {name} takes Gemini web or an AI Studio picture model."
                    ),
                };
                bad.push(violation(Rule::Pictures, job, Some(step), message));
            }
            if let Some(known) = ctx.known
                && !known.contains(step.as_str())
            {
                bad.push(violation(
                    Rule::Unknown,
                    job,
                    Some(step),
                    format!("{step} is not a model Asterick knows; add it to asterick.toml first."),
                ));
            }
        }
    }
    for (job, step) in duplicates(table) {
        bad.push(violation(
            Rule::Duplicate,
            job,
            Some(&step),
            format!("{step} is on {} twice.", title(job)),
        ));
    }
    if let Some(step) = judge_local(table) {
        bad.push(violation(
            Rule::JudgeLocal,
            Purpose::Judge,
            Some(&step),
            "The reviewer never uses the local model: a score from a judge nobody measured is not a score.".to_owned(),
        ));
    }
    for (writers, step) in no_checker(table) {
        bad.push(violation(
            Rule::NoChecker,
            Purpose::Check,
            Some(&step),
            format!(
                "When {step} writes {}, the second reader has no other model to read it. Add a second model to it.",
                writer_words(&writers, ctx.overridden)
            ),
        ));
    }
    warnings(table, ctx, &mut report.warnings);
    report
}

fn warnings(
    table: &HashMap<Purpose, Vec<String>>,
    ctx: &RuleContext<'_>,
    out: &mut Vec<Violation>,
) {
    if let Some(lead) = route(table, Purpose::Check).first() {
        let led: Vec<&str> = WRITERS
            .into_iter()
            .filter(|writer| route(table, *writer).first() == Some(lead))
            .map(title)
            .collect();
        if !led.is_empty() {
            out.push(violation(
                Rule::CheckerLeads,
                Purpose::Check,
                Some(lead),
                format!(
                    "{lead} leads the second reader and also writes first for {}; it is skipped for that work every time.",
                    led.join(", ").to_lowercase()
                ),
            ));
        }
    }
    // A judge is never weaker than the writer: with nothing strong enough on the second reader,
    // every reply the lead writer makes is left for the owner.
    for writer in [Purpose::Reply, Purpose::Quote] {
        let Some(lead) = route(table, writer).first() else {
            continue;
        };
        let check = route(table, Purpose::Check);
        let judged = check
            .iter()
            .any(|step| step != lead && strength::may_judge(Some(lead), step));
        if !check.is_empty() && !judged {
            out.push(violation(
                Rule::WeakJudge,
                Purpose::Check,
                Some(lead),
                format!(
                    "No model on the second reader is as strong as {lead}, which writes {} first, so what it writes cannot be judged and is left for you. Add a model at least as strong (Claude Opus for Claude Sonnet).",
                    title(writer).to_lowercase()
                ),
            ));
        }
    }
    for job in [Purpose::Check, Purpose::Judge] {
        for step in route(table, job).iter().filter(|step| is_paced(step)) {
            out.push(violation(
                Rule::PacedOnBusyJob,
                job,
                Some(step),
                format!(
                    "{step} runs for every candidate on {} and is paced by Comma; it may slow the autopilot.",
                    title(job).to_lowercase()
                ),
            ));
        }
    }
    for job in Purpose::ALL {
        let steps = route(table, job);
        let capped = |step: &String| {
            ctx.caps
                .iter()
                .any(|cap| &cap.step == step && (cap.tasks.is_empty() || cap.tasks.contains(&job)))
        };
        if !steps.is_empty() && steps.iter().all(capped) {
            out.push(violation(
                Rule::AllCapped,
                job,
                None,
                format!(
                    "Every model on {} has a cap; the route can run dry.",
                    title(job)
                ),
            ));
        }
        let relay = steps.iter().find(|step| gemini_web_via(step) == Some(true));
        if let Some(relay) = relay
            && steps.iter().any(|step| gemini_web_via(step) == Some(false))
        {
            out.push(violation(
                Rule::SameComma,
                job,
                Some(relay),
                format!(
                    "{} has Gemini web both direct and through Relay; both reach the same Comma and Google account, so {relay} is skipped after the direct step fails. Use [neon] via = \"relay\" to switch instead.",
                    title(job)
                ),
            ));
        }
        if steps.len() == 1 && !LOCKED.contains(&job) {
            out.push(violation(
                Rule::OneStep,
                job,
                steps.first().map(String::as_str),
                format!("{} has one model and nothing after it.", title(job)),
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::config::{RoutingConfig, ToolChannel};

    fn known() -> HashSet<String> {
        let mut steps: HashSet<String> = RoutingConfig::default()
            .steps()
            .into_values()
            .flatten()
            .collect();
        steps.insert("relay:gemini-web:Neon".to_owned());
        steps.insert("relay:claude:opus".to_owned());
        steps
    }

    fn table(changes: &[(Purpose, &[&str])]) -> HashMap<Purpose, Vec<String>> {
        let mut table = RoutingConfig::default().steps();
        for (job, steps) in changes {
            table.insert(*job, steps.iter().map(|&step| step.to_owned()).collect());
        }
        table
    }

    fn check_with(changes: &[(Purpose, &[&str])], privacy: PrivacyConfig, caps: &[Cap]) -> Report {
        let known = known();
        let overridden: Vec<Purpose> = changes.iter().map(|(job, _)| *job).collect();
        validate(
            &table(changes),
            &RuleContext {
                privacy,
                known: Some(&known),
                caps,
                overridden: &overridden,
            },
        )
    }

    fn check(changes: &[(Purpose, &[&str])]) -> Report {
        check_with(changes, PrivacyConfig::default(), &[])
    }

    fn rules(found: &[Violation]) -> Vec<Rule> {
        found.iter().map(|violation| violation.rule).collect()
    }

    const FLASH: &str = "gemini:gemini-3.5-flash";
    const LITE: &str = "gemini:gemini-3.1-flash-lite";
    const SONNET: &str = "relay:claude:sonnet";

    #[test]
    fn the_defaults_pass() {
        assert!(check(&[]).passes(), "{:?}", check(&[]).violations);
    }

    #[test]
    fn a_step_that_is_not_a_provider_is_refused() {
        let report = check(&[(Purpose::Reply, &["openai:gpt", FLASH])]);
        assert!(rules(&report.violations).contains(&Rule::BadStep));
    }

    #[test]
    fn an_empty_route_is_refused() {
        let report = check(&[(Purpose::Reply, &[])]);
        assert_eq!(rules(&report.violations), [Rule::Empty]);
    }

    #[test]
    fn a_private_job_may_not_name_a_cloud_step() {
        for job in [Purpose::Post, Purpose::Learn, Purpose::Other] {
            let report = check_with(&[(job, &[FLASH, "glm"])], PrivacyConfig::NONE, &[]);
            assert!(
                rules(&report.violations).contains(&Rule::PrivateOnCloud),
                "{job:?}"
            );
        }
    }

    #[test]
    fn a_job_with_its_exception_may_name_a_cloud_step() {
        let posts = PrivacyConfig {
            posts_to_cloud: true,
            ..PrivacyConfig::NONE
        };
        assert!(check_with(&[(Purpose::Post, &[FLASH, "glm"])], posts, &[]).passes());
        let learning = PrivacyConfig {
            learning_to_cloud: true,
            ..PrivacyConfig::NONE
        };
        assert!(check_with(&[(Purpose::Learn, &[FLASH, "glm"])], learning, &[]).passes());
    }

    #[test]
    fn private_chat_takes_no_override_even_one_that_says_glm() {
        let report = check(&[(Purpose::PrivateChat, &["glm"])]);
        assert_eq!(rules(&report.violations), [Rule::Locked]);
    }

    #[test]
    fn other_takes_no_override() {
        let report = check(&[(Purpose::Other, &["glm"])]);
        assert_eq!(rules(&report.violations), [Rule::Locked]);
    }

    #[test]
    fn vision_may_not_name_glm_or_groq() {
        for step in ["glm", "groq:openai/gpt-oss-120b"] {
            let report = check(&[(Purpose::Vision, &[FLASH, step])]);
            assert!(
                rules(&report.violations).contains(&Rule::NoVision),
                "{step}"
            );
        }
    }

    #[test]
    fn haiku_is_refused_on_every_route_with_words_that_say_what_to_pick() {
        for job in [Purpose::Judge, Purpose::Check, Purpose::Reply, Purpose::Chat] {
            let report = check(&[(job, &["relay:claude:opus", "relay:claude:haiku"])]);
            let haiku: Vec<&Violation> = report
                .violations
                .iter()
                .filter(|violation| violation.rule == Rule::Haiku)
                .collect();
            assert_eq!(haiku.len(), 1, "{job:?}: {:?}", report.violations);
            assert_eq!(haiku[0].job, job);
            assert_eq!(haiku[0].step.as_deref(), Some("relay:claude:haiku"));
            assert!(
                haiku[0].message.contains("Claude Haiku")
                    && haiku[0].message.contains("Claude Sonnet or Claude Opus"),
                "{}",
                haiku[0].message
            );
            assert!(!report.passes());
        }
    }

    #[test]
    fn a_second_reader_weaker_than_the_lead_reply_writer_is_warned_about() {
        // Sonnet writes replies first by default; Flash cannot judge it, Opus can.
        let weak = check(&[(Purpose::Check, &[FLASH, LITE])]);
        let warned: Vec<&Violation> = weak
            .warnings
            .iter()
            .filter(|warning| warning.rule == Rule::WeakJudge)
            .collect();
        assert!(!warned.is_empty(), "{:?}", weak.warnings);
        assert_eq!(warned[0].step.as_deref(), Some(SONNET));
        assert!(warned[0].message.contains("Claude Opus"));
        let strong = check(&[(Purpose::Check, &["relay:claude:opus", FLASH])]);
        assert!(!rules(&strong.warnings).contains(&Rule::WeakJudge));
        // The defaults themselves raise no such warning.
        assert!(!rules(&check(&[]).warnings).contains(&Rule::WeakJudge));
    }

    #[test]
    fn the_judge_may_not_name_glm() {
        let report = check(&[(Purpose::Judge, &[LITE, "glm"])]);
        assert_eq!(rules(&report.violations), [Rule::JudgeLocal]);
    }

    #[test]
    fn a_check_route_of_one_model_that_also_writes_is_refused() {
        let report = check(&[(Purpose::Check, &[SONNET])]);
        assert_eq!(rules(&report.violations), [Rule::NoChecker]);
        assert_eq!(report.violations[0].step.as_deref(), Some(SONNET));
    }

    #[test]
    fn a_check_route_of_one_model_that_writes_nothing_is_allowed() {
        let report = check(&[(Purpose::Check, &["relay:claude:opus"])]);
        assert!(report.passes(), "{:?}", report.violations);
        assert!(rules(&report.warnings).contains(&Rule::OneStep));
    }

    #[test]
    fn changing_a_writer_route_can_break_the_check_route() {
        // The check route alone is fine until a writer starts using its only model.
        let check_only: &[&str] = &["relay:claude:opus"];
        assert!(check(&[(Purpose::Check, check_only)]).passes());
        let posts = PrivacyConfig {
            posts_to_cloud: true,
            ..PrivacyConfig::default()
        };
        let report = check_with(
            &[
                (Purpose::Check, check_only),
                (Purpose::ShipLog, &["relay:claude:opus", SONNET]),
            ],
            posts,
            &[],
        );
        assert_eq!(rules(&report.violations), [Rule::NoChecker]);
        assert_eq!(report.violations[0].job, Purpose::Check);
        // The post writer is named, not "replies".
        let message = &report.violations[0].message;
        assert!(message.contains("writes project posts,"), "{message}");
        assert!(!message.contains("replies"), "{message}");
    }

    #[test]
    fn no_checker_names_every_writer_of_the_step_the_changed_one_first() {
        let table: HashMap<Purpose, Vec<String>> = [
            (Purpose::Check, vec![SONNET.to_owned()]),
            (Purpose::Reply, vec![SONNET.to_owned()]),
            (Purpose::Post, vec![SONNET.to_owned()]),
        ]
        .into_iter()
        .collect();
        let found = no_checker(&table);
        assert_eq!(
            found,
            [(vec![Purpose::Reply, Purpose::Post], SONNET.to_owned())]
        );
        assert_eq!(
            writer_words(&found[0].0, &[Purpose::Post]),
            "posts or replies"
        );
        assert_eq!(writer_words(&[Purpose::Post], &[]), "posts");
    }

    #[test]
    fn a_step_twice_on_one_route_is_refused() {
        let report = check(&[(Purpose::Reply, &[FLASH, LITE, FLASH])]);
        assert_eq!(rules(&report.violations), [Rule::Duplicate]);
    }

    #[test]
    fn a_step_the_registry_does_not_know_is_refused() {
        let report = check(&[(Purpose::Reply, &["gemini:gemini-9-ultra", FLASH])]);
        assert_eq!(rules(&report.violations), [Rule::Unknown]);
    }

    #[test]
    fn a_checker_that_leads_a_writer_route_is_a_warning_not_a_refusal() {
        let report = check(&[
            (Purpose::Reply, &[FLASH, SONNET]),
            (Purpose::Check, &[FLASH, "relay:claude:opus"]),
        ]);
        assert!(report.passes());
        assert!(rules(&report.warnings).contains(&Rule::CheckerLeads));
    }

    #[test]
    fn ai_studio_on_check_is_paced_too() {
        assert!(is_paced("comma:aistudio:gemini-4-neon"));
        assert!(!is_paced("gemini:gemini-3.5-flash-lite"));
        assert!(!is_paced("relay:claude:opus"));
    }

    #[test]
    fn a_bad_aistudio_section_is_warned_about_and_the_default_is_not() {
        assert_eq!(aistudio_warnings(&AiStudioConfig::default()), Vec::<String>::new());
        let bad = AiStudioConfig {
            via: AiStudioVia::GeminiWeb,
            root: "aistudio".into(),
            user: 12,
            tool_channel: ToolChannel::Schema,
            timeout_seconds: 20,
        };
        let lines = aistudio_warnings(&bad);
        // The schema channel is built: it is no warning.
        assert_eq!(lines.len(), 4, "{lines:?}");
        assert!(!lines.iter().any(|line| line.contains("tool_channel")), "{lines:?}");
        for word in ["via", "timeout_seconds", "user", "root"] {
            assert!(lines.iter().any(|line| line.contains(word)), "{word}: {lines:?}");
        }
        let long = AiStudioConfig { timeout_seconds: 2_000, ..AiStudioConfig::default() };
        assert!(aistudio_warnings(&long)[0].contains("15 minutes"));
    }

    #[test]
    fn gemini_web_on_check_or_judge_is_a_warning() {
        let report = check(&[(Purpose::Judge, &["relay:gemini-web:Neon", LITE])]);
        assert!(report.passes());
        assert!(rules(&report.warnings).contains(&Rule::PacedOnBusyJob));
    }

    #[test]
    fn a_route_whose_every_step_is_capped_is_a_warning() {
        let caps = [Cap {
            step: SONNET.to_owned(),
            per_day: Some(5),
            per_hour: None,
            tasks: vec![Purpose::ShipLog],
        }];
        let report = check_with(
            &[(Purpose::ShipLog, &[SONNET])],
            PrivacyConfig::default(),
            &caps,
        );
        assert!(rules(&report.warnings).contains(&Rule::AllCapped));
        // A cap for other work does not hold this route.
        let reply = check_with(
            &[(Purpose::Reply, &[SONNET])],
            PrivacyConfig::default(),
            &caps,
        );
        assert!(!rules(&reply.warnings).contains(&Rule::AllCapped));
    }

    /// Where a picture may come from, in the app as at start: an AI Studio picture model on the
    /// image route only, and no AI Studio chat model there.
    #[test]
    fn ai_studio_picture_models_are_on_the_image_route_only() {
        for step in ["comma:aistudio:gemini-nano-banana-3", "comma:aistudio:gemini-3.1-flash-image"] {
            assert!(!rules(&check(&[(Purpose::Image, &[step])]).violations).contains(&Rule::Pictures), "{step}");
            for job in [Purpose::Chat, Purpose::Reply, Purpose::Judge] {
                let report = check(&[(job, &[step, SONNET])]);
                let refused = report.violations.iter().find(|violation| violation.rule == Rule::Pictures);
                assert!(refused.is_some_and(|violation| violation.message.contains("only draws pictures")), "{job:?} {step}: {report:?}");
            }
        }
        let report = check(&[(Purpose::Image, &["comma:aistudio:gemini-4-neon"])]);
        let refused = report.violations.iter().find(|violation| violation.rule == Rule::Pictures);
        assert!(refused.is_some_and(|violation| violation.message.contains("draws nothing")), "{report:?}");
        // Gemini web on the image route, and AI Studio chat models elsewhere, are as they were.
        assert!(!rules(&check(&[(Purpose::Image, &["comma:gemini-web:Neon"])]).violations).contains(&Rule::Pictures));
        assert!(!rules(&check(&[(Purpose::Chat, &["comma:aistudio:gemini-4-neon"])]).violations).contains(&Rule::Pictures));
    }
}
