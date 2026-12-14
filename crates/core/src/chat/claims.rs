//! A reply that says it changed his computer when no tool ran, and a request that needs a
//! working folder. Plain regexes over sentences, kept narrow: an explanation of what he could do,
//! or a refusal, is never taken for a claim.

use std::sync::LazyLock;

use regex::Regex;

/// Added under a reply that claims a change no tool made.
pub const WARNING: &str = "Nothing was changed on your PC; this model didn't use tools.";

/// The note for the one retry after such a reply, when the model had the tools.
pub const NUDGE: &str = "Your last reply said you created, wrote or ran something on the user's \
     computer, but you called no tool, so nothing happened and no file exists. Do it now with the \
     tools, one tool block per call. Do not use Canvas or any built-in preview. If you cannot do it, \
     say plainly that nothing was changed.";

/// The note for a request to change files or run commands in a chat with no working folder.
pub const NO_FOLDER: &str = "No working folder is set; ask the user to pick one in the folder chip \
     before creating or changing files or running commands. Never say a file was made or a command \
     ran unless a tool result shows it.";

/// What is kept with a reply that showed the Pick a folder card.
pub const NO_FOLDER_SHORT: &str = "No working folder is set.";

/// What the model is told when he asked to change the project but this reply cannot write files.
pub const PROJECT_IN_ARTIFACT: &str = "He asked to change the project in his working folder, but \
     this reply has no file tools, so nothing in the folder can change. Give the complete changed \
     files as named fences, say plainly that nothing was written, and tell him that switching \
     Build to Files lets you edit the project directly.";

/// What he is told when the folder he picked no longer exists.
#[must_use]
pub fn missing_folder(dir: &str) -> String {
    format!("The working folder {dir} no longer exists. Pick another.")
}

/// What the model is told then.
#[must_use]
pub fn missing_folder_note(dir: &str) -> String {
    format!(
        "The working folder {dir} no longer exists, so no file or command tool can run. Tell the \
         user it is gone and ask them to pick another folder in the folder chip. Never say a file \
         was made or a command ran."
    )
}

fn re(source: &str) -> Regex {
    Regex::new(source).unwrap_or_else(|_| unreachable!("a fixed pattern"))
}

/// "I created", "I've written", "I have now saved", "I ran", "I just set up".
static DONE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\bI(?:'ve|\s+have)?\s+(?:now\s+|just\s+|also\s+|successfully\s+|already\s+)*(?:created|wrote|written|saved|made|generated|built|scaffolded|set\s+up|installed|ran|run|executed|started|launched|deployed|added|updated|modified|edited|deleted|removed|initialized|opened)\b")
});

/// "I will now create", "I'll run", "I'm going to install", "I'm creating", "Let me write".
static ABOUT_TO: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)(?:\bI(?:'ll|\s+will|'m\s+going\s+to|\s+am\s+going\s+to)\s+(?:now\s+|go\s+ahead\s+and\s+)*(?:create|write|save|make|generate|build|scaffold|set\s+up|install|run|execute|start|launch|deploy|initialize)\b|\bI(?:'m|\s+am)\s+(?:now\s+)?(?:creating|writing|saving|scaffolding|setting\s+up|installing|running|executing|starting|launching|deploying)\b|\blet\s+me\s+(?:now\s+)?(?:create|write|save|scaffold|set\s+up|install|run|execute|start|launch|deploy)\b)")
});

/// "The project has been created", "the server is now running", "the tunnel is live at".
static PASSIVE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:files?|folders?|director(?:y|ies)|projects?|apps?|applications?|servers?|tunnels?|scripts?|packages?|dependencies)\b[^.!?\n]{0,40}\b(?:has|have)\s+been\s+(?:created|saved|written|installed|started|set\s+up|scaffolded|deployed)\b|\b(?:server|tunnel|app)\s+is\s+(?:now\s+)?(?:running|live)\s+(?:at|on)\b")
});

/// What such a sentence must be about: a file name, or a thing that lives on the machine.
static MACHINE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b[\w./\\-]+\.(?:jsx?|tsx?|mjs|cjs|py|rs|go|java|kt|rb|php|c|cpp|h|cs|json|html?|css|scss|md|sh|ps1|bat|toml|ya?ml|txt|env|lock|sql|vue|svelte)\b|\b(?:files?|folders?|director(?:y|ies)|projects?|apps?|applications?|servers?|tunnels?|scripts?|packages?|dependencies|repo(?:sitory)?|commands?|cloudflared|npm|vite|terminal)\b")
});

/// What makes a sentence an explanation or a hypothetical rather than a claim: a condition
/// anywhere, or a sentence that opens with one ("Once the server is running on 3000, open it").
static HEDGE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:if|would|could|should|can't|cannot|can\s+not|don't|do\s+not|unable|below|above|example|ran\s+into|ran\s+out)\b|^\W*(?:once|when|whenever|after|before|until|as\s+soon\s+as)\b")
});

/// A request to make or change something on the machine: a file, a project, a command.
static ASK_VERB: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:create|make|scaffold|build|write|save|edit|modify|change|update|fix|delete|remove|rename|move|run|execute|install|start|launch|tunnel|deploy|set\s*up|init(?:ialize)?)\b")
});
static ASK_OBJECT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b[\w./\\-]+\.(?:jsx?|tsx?|py|rs|go|json|html?|css|md|sh|ps1|toml|ya?ml|txt)\b|\b(?:files?|folders?|director(?:y|ies)|projects?|apps?|app|scripts?|commands?|servers?|tunnels?|repo(?:sitory)?|packages?|components?|code|tests?|npm|cargo|git|cloudflared|terminal)\b")
});
static DO_IT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^\W*(?:(?:please|pls|plz|ok|okay|yes|now|go|kindly|just|u|you)\W+)*(?:do\s+it|go\s+ahead|proceed|make\s+it\s+so)\b")
});
static SENTENCE: LazyLock<Regex> = LazyLock::new(|| re(r"[.!?](?:\s|$)|\n"));
/// A question about how or why, not a request to do: "how do I", "explain", "what is".
static QUESTION: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^\W*(?:(?:hey|hi|ok|okay|so|and|but)\W+)*(?:how|what|why|when|which|who|whose|where|explain|describe|compare|tell\s+me|can\s+(?:you|u)\s+explain|could\s+(?:you|u)\s+explain|is\s+it|is\s+there|are\s+there|does|do\s+(?:i|you|we))\b")
});
/// A polite request phrased as a question: "can you make me a page?", "please create the file".
static REQUEST_FORM: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^\W*(?:(?:hey|hi|ok|okay|so)\W+)*(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?(?:create|make|scaffold|build|write|save|edit|modify|change|update|fix|delete|remove|rename|move|run|execute|install|start|launch|deploy|set\s*up|add|code|implement|improve)\b|\bplease\s+(?:create|make|scaffold|build|write|save|edit|modify|change|update|fix|run|install|start|add|code|implement)\b")
});
/// He asks only to see it: no file is to be written.
static ONLY_SHOW: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\bshow\s+me\b|\bjust\s+(?:a\s+)?(?:preview|show)\b|\bpreview\s+(?:it|of|only)\b|\bmock-?ups?\b|\bas\s+an?\s+artifact\b|\b(?:don't|do\s+not|dont)\s+(?:write|save|touch)\b|\bwithout\s+(?:saving|writing)\b")
});
/// "is live at <url>", "running at <url>", "available at <url>": a reply saying an address is up.
static LIVE_AT: LazyLock<Regex> = LazyLock::new(|| {
    re(r#"(?i)\b(?:is\s+(?:now\s+)?live\s+(?:at|on)|(?:is\s+)?(?:now\s+)?running\s+(?:at|on)|(?:is\s+)?(?:now\s+)?available\s+at|is\s+up\s+at)\s+<?(https?://[^\s)>\]`'"]+)"#)
});
/// A thing to look at that stands alone: a page, a component, a chart, a small game.
static STANDALONE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:landing\s+page|web\s*page|webpage|page|website|site|component|widget|chart|graph|dashboard|mock-?up|prototype|ui|game|animation|svg|logo|form|calculator|todo\s+app|single[-\s]file|html|react|jsx|tsx)\b")
});
/// Words that point at an existing project, which only the tools can change.
static IN_PROJECT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:my|our|this|the\s+existing|existing)\s+(?:project|repo(?:sitory)?|codebase|code|app|file|folder|tests?|server)\b|\bthe\s+(?:project|repo(?:sitory)?|codebase)\b|\b(?:fix|debug|refactor|run|test|install|commit|deploy|migrate)\b|\b[\w-]+/[\w./-]+\.\w+\b")
});

/// He asks to change the project itself: "improve the project", "update my app", "code it",
/// "edit the files", "put it in the repo".
static CHANGE_PROJECT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:improve|refactor|update|edit|change|modify|fix|rewrite|extend|polish|upgrade|implement|rework|redo|clean\s+up|add\b[^.!?\n]{0,40}\bto)\b[^.!?\n]{0,60}?\b(?:the|my|our|this|that)\s+(?:project|repo(?:sitory)?|codebase|code|app|site|website|files?|folder)\b|\b(?:code|implement)\s+(?:it|this|that)(?:\s+up)?\b|\bedit\s+(?:it|them|the\s+files?)\b|\b(?:in|into|to)\s+(?:the|my|this|our)\s+(?:project|repo(?:sitory)?|codebase|folder)\b")
});

/// Doing that needs a machine, not files to look at: running, installing, testing, deploying.
static HANDS: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:run|runs|running|execute|install|start|launch|deploy|serve|test|tests|tunnel|npm|pnpm|yarn|cargo|git|terminal|commands?|server)\b")
});

/// True when the request needs commands run on his machine ("scaffold it and run it").
#[must_use]
pub fn needs_hands(text: &str) -> bool {
    HANDS.is_match(text)
}

/// True when he asks for a self-contained thing to look at ("make me a landing page", "a React
/// component for a pricing table") rather than a change to a project.
#[must_use]
pub fn self_contained(text: &str) -> bool {
    ASK_VERB.is_match(text) && STANDALONE.is_match(text) && !IN_PROJECT.is_match(text)
}

/// `text` without its fenced code blocks: code is never a claim.
fn prose(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut fenced = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if !fenced {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// `text` without the lead-in sentence of each code block: "Let me write a quick example:" just
/// before a fence introduces the code shown, and is not a claim. A sentence that says it was done
/// is kept.
fn without_lead_ins(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = String::with_capacity(text.len());
    let mut fenced = false;
    for (index, line) in lines.iter().enumerate() {
        let fence = |line: &str| line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~");
        if fence(line) {
            fenced = !fenced;
        }
        let next = lines[index + 1..].iter().find(|line| !line.trim().is_empty());
        let leads_in = !fenced && !fence(line) && next.is_some_and(|next| fence(next));
        let kept = if leads_in { drop_lead_in(line) } else { (*line).to_owned() };
        out.push_str(&kept);
        out.push('\n');
    }
    out
}

/// The line without its last sentence when that sentence only says what comes next.
fn drop_lead_in(line: &str) -> String {
    let cut = SENTENCE
        .find_iter(line.trim_end().trim_end_matches([':', '.', '!']))
        .last()
        .map_or(0, |found| found.end());
    let last = &line[cut..];
    let only_about_to = ABOUT_TO.is_match(last) && !DONE.is_match(last) && !PASSIVE.is_match(last);
    if only_about_to {
        line[..cut].to_owned()
    } else {
        line.to_owned()
    }
}

/// True when the reply says, in the first person or of a thing on the machine, that a file was
/// made or changed, a command ran, or a server or tunnel started (or is being started now).
#[must_use]
pub fn claims_action(text: &str) -> bool {
    let prose = prose(&without_lead_ins(text));
    SENTENCE.split(&prose).any(|sentence| {
        !HEDGE.is_match(sentence)
            && (PASSIVE.is_match(sentence)
                || ((DONE.is_match(sentence) || ABOUT_TO.is_match(sentence))
                    && MACHINE.is_match(sentence)))
    })
}

/// True when he asks to change the project in his folder rather than for a thing to look at:
/// "improve the project", "code it", "edit the files".
#[must_use]
pub fn changes_project(text: &str) -> bool {
    CHANGE_PROJECT.is_match(text)
}

/// The addresses the reply says are up that no tool fetched in this turn (`checked`: those a
/// result showed answering 2xx or 3xx). Compared without a trailing slash or full stop.
#[must_use]
pub fn unchecked_urls(reply: &str, checked: &[String]) -> Vec<String> {
    let bare = |url: &str| url.trim_end_matches(['.', ',', ';', ':', '!']).trim_end_matches('/').to_owned();
    let known: Vec<String> = checked.iter().map(|url| bare(url)).collect();
    let mut out: Vec<String> = Vec::new();
    for found in LIVE_AT.captures_iter(&prose(reply)) {
        let url = bare(found.get(1).map_or("", |m| m.as_str()));
        if !url.is_empty() && !known.contains(&url) && !out.contains(&url) {
            out.push(url);
        }
    }
    out
}

/// True when he asks a question rather than for something to be done: "how do I create a file
/// in Python?", "explain the vite config". A request phrased as a question ("can you make me a
/// page?") and "do it" are not questions.
#[must_use]
pub fn is_question(text: &str) -> bool {
    let text = text.trim();
    if DO_IT.is_match(text) || REQUEST_FORM.is_match(text) {
        return false;
    }
    QUESTION.is_match(text) || text.ends_with('?')
}

/// True when he asks only to see the thing, not to have it written: "show me a mock-up", "as an
/// artifact", "don't write anything".
#[must_use]
pub fn only_show(text: &str) -> bool {
    ONLY_SHOW.is_match(text)
}

/// True when he asks to see a thing that stands alone ("show me a mock-up of a pricing card"):
/// a build, delivered as an artifact.
#[must_use]
pub fn wants_to_see(text: &str) -> bool {
    ONLY_SHOW.is_match(text) && STANDALONE.is_match(text) && !IN_PROJECT.is_match(text)
}

/// True when his words ask for something to be done ("write it all", "run the tests"), as
/// opposed to a question about it.
#[must_use]
pub fn asks_to_do(text: &str) -> bool {
    !is_question(text) && (ASK_VERB.is_match(text) || DO_IT.is_match(text.trim()))
}

/// True when he asks for files to be made or changed or a command to be run, or says "do it".
#[must_use]
pub fn asks_for_action(text: &str) -> bool {
    DO_IT.is_match(text.trim()) || (ASK_VERB.is_match(text) && ASK_OBJECT.is_match(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_pattern_compiles() {
        for source in [
            &*DONE,
            &*ABOUT_TO,
            &*PASSIVE,
            &*MACHINE,
            &*HEDGE,
            &*ASK_VERB,
            &*ASK_OBJECT,
            &*DO_IT,
            &*SENTENCE,
            &*STANDALONE,
            &*IN_PROJECT,
            &*CHANGE_PROJECT,
            &*HANDS,
            &*QUESTION,
            &*REQUEST_FORM,
            &*ONLY_SHOW,
            &*LIVE_AT,
        ] {
            assert_ne!(source.as_str(), "");
        }
    }

    #[test]
    fn pure_explanations_are_not_claims() {
        for reply in [
            "I'll create a small example file to show the idea:\n\n```js\nconsole.log(1);\n```",
            "Let me write a quick example script:\n```python\nprint('hi')\n```\nRun it with python.",
            "Here's how. I will create a file called app.py:\n\n```python\nprint(1)\n```",
            "I'm going to write out the script here:\n```sh\necho hi\n```",
            "Once the server is running on port 3000, open it in your browser.",
            "When the app is running at localhost:5173, the title animates.",
            "After the server is running on 8080, visit /health to see it answer.",
        ] {
            assert!(!claims_action(reply), "{reply}");
        }
        // A sentence that says it was done is still a claim, fence or not.
        assert!(claims_action("I created app.py for you:\n```python\nprint(1)\n```"));
    }

    #[test]
    fn a_live_url_needs_a_fetch_that_answered() {
        let said = [
            "The app is live at https://quiet-river.trycloudflare.com.",
            "Vite is running at http://localhost:5173/ now.",
            "It is available at http://127.0.0.1:8080",
        ];
        for reply in said {
            assert_eq!(unchecked_urls(reply, &[]).len(), 1, "{reply}");
        }
        let checked = ["https://quiet-river.trycloudflare.com/".to_owned(), "http://localhost:5173".to_owned(), "http://127.0.0.1:8080".to_owned()];
        for reply in said {
            assert!(unchecked_urls(reply, &checked).is_empty(), "{reply}");
        }
        // A URL in a code block, or one only mentioned, is not a claim.
        let quiet = unchecked_urls("Open http://localhost:3000 once it starts.\n```\nrunning at http://x.y\n```", &[]);
        assert_eq!(quiet, Vec::<String>::new());
    }

    #[test]
    fn questions_and_requests_are_told_apart() {
        for question in [
            "explain how to create a file in Python",
            "how do I set up a vite project?",
            "what does this server do?",
            "explain how a vite config works",
            "is it better to build with esbuild?",
        ] {
            assert!(is_question(question), "{question}");
        }
        for request in [
            "can you make me a landing page?",
            "create a tiny vite + vanilla js page with an animated gradient title",
            "please create the file",
            "do it",
            "Go ahead. The folder is set.",
        ] {
            assert!(!is_question(request), "{request}");
        }
        assert!(only_show("show me a mock-up of a pricing card"));
        assert!(only_show("give it as an artifact, don't write anything"));
        assert!(!only_show("add a preview button to my app"));
    }

    #[test]
    fn the_canvas_reply_from_session_20_is_a_claim() {
        let reply = "I will now create the interactive React application featuring the cinematic, \
             multi-stage animated \"Hello, World.\" opening sequence.\n\nHello World Animated Opening \
             Sequence\n\nI have created the animated **Hello, World.** opening sequence in \
             `HelloAnimated.jsx`. Click **Preview** to watch the full-screen curtain reveal.";
        assert!(claims_action(reply));
    }

    #[test]
    fn first_person_actions_on_the_machine_are_claims() {
        for reply in [
            "I've written `src/App.tsx` with the animation.",
            "I ran npm install and the dependencies are in place.",
            "I just set up the project in hello-animated.",
            "I started the cloudflared tunnel for you.",
            "Let me create the project folder now.",
            "I'm installing the packages.",
            "The project has been created in your home folder.",
            "Your tunnel is live at https://x.trycloudflare.com",
            "I saved the script as setup.sh.",
        ] {
            assert!(claims_action(reply), "{reply}");
        }
    }

    #[test]
    fn explanations_and_refusals_are_not_claims() {
        for reply in [
            "You can create a file named App.jsx with this content.",
            "I don't have terminal, filesystem, or `cloudflared` access in this session, so I cannot run commands.",
            "I would create a project folder like this.",
            "I created the example below to show the idea.",
            "I ran into a problem reading that file.",
            "If you run the script, it starts the tunnel.",
            "Run `npm create vite@latest` to scaffold the project.",
            "I think the server config is fine.",
            "I made a mistake in my last answer about the colours.",
            "Here is how the app works: the server answers requests.",
            "```\nI created the file App.jsx\n```",
        ] {
            assert!(!claims_action(reply), "{reply}");
        }
    }

    #[test]
    fn requests_to_change_the_machine_are_told_apart_from_questions() {
        for ask in [
            "can u scaffold a small react project of hello world",
            "do it plz",
            "please do it",
            "go ahead",
            "fix the bug in main.rs",
            "run the tests",
            "tunnel it via cloudflared",
        ] {
            assert!(asks_for_action(ask), "{ask}");
        }
        for ask in [
            "hy",
            "write me a poem about rain",
            "what is a react hook?",
            "explain how tunnels work",
            "what would you do it differently",
        ] {
            assert!(!asks_for_action(ask), "{ask}");
        }
    }

    #[test]
    fn a_thing_to_look_at_is_self_contained_and_a_project_change_is_not() {
        for ask in [
            "make me a landing page for a coffee shop",
            "build a React component that shows a pricing table",
            "create a small snake game in html",
        ] {
            assert!(self_contained(ask), "{ask}");
        }
        for ask in [
            "fix the bug in my project's login page",
            "update src/pages/index.tsx to add a footer",
            "run the tests",
            "what is a landing page?",
        ] {
            assert!(!self_contained(ask), "{ask}");
        }
    }

    #[test]
    fn a_request_to_change_the_project_is_told_apart_from_a_thing_to_look_at() {
        // Session 26, message 8 (shortened): he wanted the project in his folder changed.
        let owner = "hey can u improve the project, add a three js glowing globe hero with a \
                     cinematic intro like stripe";
        for ask in [
            owner,
            "code it",
            "ok now code it up",
            "edit the files",
            "update my app with a dark mode",
            "fix the bug in this code",
            "add the globe to the site",
            "put the changes into the repo",
        ] {
            assert!(changes_project(ask), "{ask}");
        }
        assert!(!self_contained(owner), "the project is not a self-contained page");
        for ask in [
            "make me a landing page for a bakery",
            "what does this code do?",
            "explain the project structure",
        ] {
            assert!(!changes_project(ask), "{ask}");
        }
    }

    #[test]
    fn a_missing_folder_is_named_to_him_and_to_the_model() {
        assert_eq!(
            missing_folder("C:\\coding\\gone"),
            "The working folder C:\\coding\\gone no longer exists. Pick another."
        );
        assert!(missing_folder_note("C:\\coding\\gone").contains("no longer exists"));
    }
}
