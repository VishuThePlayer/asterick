# Overnight inventory

Generated for branch feat/x-pipeline-review. Plain sorted lists. asterick.toml values are not included.

## 1. HTTP routes (crates/server/src)

Format: path | methods | file:line. The four `app_tests.rs` rows are `#[cfg(test)]` only and are not production routes.

Total registrations: 104 (production: 100)

- /api/auth/login | POST | crates/server/src/routes.rs:79
- /api/auth/session | GET | crates/server/src/routes.rs:78
- /api/authors | GET,POST | crates/server/src/replies.rs:24
- /api/authors/{handle} | DELETE | crates/server/src/replies.rs:25
- /api/authors/{handle}/pin | PUT | crates/server/src/replies.rs:26
- /api/autopilot | GET | crates/server/src/autopilot.rs:141
- /api/autopilot/feed | GET | crates/server/src/xpages.rs:31
- /api/autopilot/log/{id}/cancelled | POST | crates/server/src/autopilot.rs:144
- /api/autopilot/{channel}/resume | POST | crates/server/src/autopilot.rs:143
- /api/autopilot/{channel}/switch | PUT | crates/server/src/autopilot.rs:142
- /api/build-in-public | GET | crates/server/src/bip.rs:34
- /api/build-in-public/stories/{id}/reject | POST | crates/server/src/bip.rs:45
- /api/build-in-public/stories/{id}/retry | POST | crates/server/src/bip.rs:44
- /api/build-in-public/versions/{id} | PUT | crates/server/src/bip.rs:35
- /api/build-in-public/versions/{id}/choose | POST | crates/server/src/bip.rs:36
- /api/build-in-public/versions/{id}/rewrite | POST | crates/server/src/bip.rs:40
- /api/drafts | GET | crates/server/src/xpages.rs:34
- /api/drafts/{id}/approve | POST | crates/server/src/routes.rs:107
- /api/drafts/{id}/hold | POST | crates/server/src/xpages.rs:39
- /api/drafts/{id}/media | POST | crates/server/src/shiplog.rs:267
- /api/drafts/{id}/not-posted | POST | crates/server/src/routes.rs:112
- /api/drafts/{id}/post | POST | crates/server/src/xpages.rs:38
- /api/drafts/{id}/posted | POST | crates/server/src/routes.rs:111
- /api/drafts/{id}/publish | POST | crates/server/src/routes.rs:109
- /api/drafts/{id}/reject | POST | crates/server/src/routes.rs:108
- /api/drafts/{id}/restore-siblings | POST | crates/server/src/routes.rs:113
- /api/drafts/{id}/schedule | POST | crates/server/src/xpages.rs:37
- /api/drafts/{id}/verify | POST | crates/server/src/routes.rs:110
- /api/engine/next | POST | crates/server/src/routes.rs:89
- /api/engine/stories/{id} | POST | crates/server/src/routes.rs:91
- /api/engine/stories/{id}/quote | POST | crates/server/src/routes.rs:92
- /api/events | GET | crates/server/src/routes.rs:81
- /api/github/sync | POST | crates/server/src/bip.rs:49
- /api/jobs/{*path} | ANY | crates/server/src/routes.rs:77
- /api/learning/formats | GET | crates/server/src/shiplog.rs:265
- /api/learning/ledger | GET | crates/server/src/learning.rs:35
- /api/learning/outcomes | GET | crates/server/src/learning.rs:37
- /api/learning/overview | GET | crates/server/src/learning.rs:36
- /api/learning/reviewer | GET | crates/server/src/learning.rs:38
- /api/learning/reviewer/measure | POST | crates/server/src/learning.rs:39
- /api/learning/rules | GET,POST | crates/server/src/learning.rs:30
- /api/learning/rules/{id} | DELETE,PATCH | crates/server/src/learning.rs:31
- /api/learning/sync | GET,POST | crates/server/src/learning.rs:28
- /api/learning/sync/settings | PUT | crates/server/src/learning.rs:29
- /api/me/analytics | GET | crates/server/src/xpages.rs:36
- /api/me/posts | GET | crates/server/src/xpages.rs:35
- /api/me/refresh | POST | crates/server/src/routes.rs:88
- /api/media | GET | crates/server/src/shiplog.rs:266
- /api/never-mention | GET,POST | crates/server/src/knowledge.rs:33
- /api/never-mention/{id} | DELETE | crates/server/src/knowledge.rs:34
- /api/now-building | GET,PUT | crates/server/src/knowledge.rs:32
- /api/projects | GET,POST | crates/server/src/knowledge.rs:25
- /api/projects/{id} | DELETE,PATCH | crates/server/src/knowledge.rs:26
- /api/projects/{id}/activity | GET | crates/server/src/knowledge.rs:31
- /api/projects/{id}/refresh | POST | crates/server/src/knowledge.rs:30
- /api/providers/usage | GET | crates/server/src/routes.rs:87
- /api/replies/attempts/{id}/not-posted | POST | crates/server/src/replies.rs:39
- /api/replies/attempts/{id}/posted | POST | crates/server/src/replies.rs:38
- /api/replies/attempts/{id}/verify | POST | crates/server/src/replies.rs:37
- /api/replies/candidates | GET | crates/server/src/replies.rs:31
- /api/replies/candidates/{id}/check | POST | crates/server/src/replies.rs:35
- /api/replies/candidates/{id}/dismiss | POST | crates/server/src/replies.rs:34
- /api/replies/candidates/{id}/quote | POST | crates/server/src/replies.rs:33
- /api/replies/candidates/{id}/send | POST | crates/server/src/xpages.rs:40
- /api/replies/candidates/{id}/suggest | POST | crates/server/src/replies.rs:32
- /api/replies/compose | POST | crates/server/src/replies.rs:36
- /api/replies/loop | PUT | crates/server/src/replies.rs:29
- /api/replies/loop/resume | POST | crates/server/src/replies.rs:30
- /api/replies/suggest | POST | crates/server/src/routes.rs:90
- /api/searches | GET,POST | crates/server/src/searches.rs:26
- /api/searches/{id} | DELETE | crates/server/src/searches.rs:27
- /api/searches/{id}/pause | PUT | crates/server/src/searches.rs:28
- /api/sessions | GET,POST | crates/server/src/routes.rs:74
- /api/sessions/{id} | DELETE | crates/server/src/routes.rs:75
- /api/sessions/{id}/messages | GET,POST | crates/server/src/routes.rs:103
- /api/shiplog | GET | crates/server/src/shiplog.rs:262
- /api/shiplog/remix | POST | crates/server/src/shiplog.rs:264
- /api/shiplog/run | POST | crates/server/src/shiplog.rs:263
- /api/skills | GET | crates/server/src/knowledge.rs:23
- /api/skills/{name} | GET | crates/server/src/knowledge.rs:24
- /api/skipped-authors | GET,POST | crates/server/src/replies.rs:27
- /api/skipped-authors/{handle} | DELETE | crates/server/src/replies.rs:28
- /api/status | GET | crates/server/src/routes.rs:76
- /api/system | GET | crates/server/src/routes.rs:85
- /api/system/stream | GET | crates/server/src/routes.rs:86
- /api/tasks | GET | crates/server/src/routes.rs:82
- /api/tasks/{id} | GET | crates/server/src/routes.rs:83
- /api/tasks/{id}/cancel | POST | crates/server/src/routes.rs:84
- /api/voice | GET | crates/server/src/voice.rs:29
- /api/voice/check | POST | crates/server/src/voice.rs:39
- /api/voice/lines/{id} | DELETE | crates/server/src/voice.rs:33
- /api/voice/scan | POST | crates/server/src/voice.rs:34
- /api/voice/sources/{source} | DELETE | crates/server/src/voice.rs:30
- /api/voice/sources/{source}/name | PUT | crates/server/src/voice.rs:32
- /api/voice/sources/{source}/on | PUT | crates/server/src/voice.rs:31
- /api/voice/upload | POST | crates/server/src/voice.rs:35
- /api/x/feed | GET | crates/server/src/routes.rs:80
- /api/x/me | GET | crates/server/src/xpages.rs:33
- /api/x/report | GET | crates/server/src/routes.rs:93
- /api/x/trace/{trace_id} | GET | crates/server/src/xpages.rs:32
- /remote/exchange | POST | crates/server/src/app_tests.rs:339
- /remote/verify | POST | crates/server/src/app_tests.rs:328
- /runs | GET | crates/server/src/app_tests.rs:352
- /{*anything} | ANY | crates/server/src/app_tests.rs:353

## 2. asterick.toml key paths (names only)

Array tables are shown as `[]`. Map keys (model and provider names) appear as path segments.

Total key paths: 120

- abilities.enabled
- autopilot.posts.enabled
- autopilot.posts.hold_minutes
- autopilot.posts.interim_per_day
- autopilot.posts.lead_minutes
- autopilot.posts.min_gap_hours
- autopilot.posts.news_max_age_hours
- autopilot.posts.per_day
- autopilot.posts.press
- autopilot.posts.project_gap_minutes
- autopilot.posts.project_per_day
- autopilot.posts.utc_offset_minutes
- autopilot.posts.window_end
- autopilot.posts.window_start
- autopilot.posts.x_max_age_hours
- autopilot.replies.enabled
- autopilot.replies.max_age_minutes
- autopilot.replies.max_gap_minutes
- autopilot.replies.min_followers
- autopilot.replies.min_gap_minutes
- autopilot.replies.min_views
- autopilot.replies.per_hour
- autopilot.replies.skip_authors
- autopilot.replies.utc_offset_minutes
- autopilot.replies.window_end
- autopilot.replies.window_start
- bind
- comma.endpoint
- database
- engine.draft_every_minutes
- engine.sources[].every_minutes
- engine.sources[].kind
- engine.sources[].url
- jobs.endpoint
- jobs.skills_dir
- model.base_url
- model.max_steps
- model.name
- model.output
- model.thinking
- model.window
- projects.clone_root
- projects.github_every_hours
- projects.read_every_minutes
- projects.repos[].name
- projects.repos[].path
- projects.repos[].summary
- providers.gemini.base_url
- providers.gemini.key_envs
- providers.gemini.limits.gemini-3.1-flash-lite.rpd
- providers.gemini.limits.gemini-3.1-flash-lite.rpm
- providers.gemini.limits.gemini-3.1-flash-lite.tpm
- providers.gemini.limits.gemini-3.5-flash-lite.rpd
- providers.gemini.limits.gemini-3.5-flash-lite.rpm
- providers.gemini.limits.gemini-3.5-flash-lite.tpm
- providers.gemini.limits.gemini-3.5-flash.rpd
- providers.gemini.limits.gemini-3.5-flash.rpm
- providers.gemini.limits.gemini-3.5-flash.tpm
- providers.gemini.timeout_seconds
- providers.groq.base_url
- providers.groq.key_envs
- providers.groq.limits.openai/gpt-oss-120b.rpd
- providers.groq.limits.openai/gpt-oss-120b.rpm
- providers.groq.limits.openai/gpt-oss-120b.tpm
- providers.groq.limits.openai/gpt-oss-20b.rpd
- providers.groq.limits.openai/gpt-oss-20b.rpm
- providers.groq.limits.openai/gpt-oss-20b.tpm
- providers.groq.limits.qwen/qwen3.8-27b.rpd
- providers.groq.limits.qwen/qwen3.8-27b.rpm
- providers.groq.limits.qwen/qwen3.8-27b.tpm
- providers.groq.timeout_seconds
- providers.openrouter.base_url
- providers.openrouter.key_envs
- providers.openrouter.limits.nvidia/nemotron-3-ultra-550b-a55b:free.rpd
- providers.openrouter.limits.nvidia/nemotron-3-ultra-550b-a55b:free.rpm
- providers.openrouter.limits.nvidia/nemotron-3-ultra-550b-a55b:free.tpm
- providers.openrouter.limits.nvidia/nemotron-3.5-super-vl:free.rpd
- providers.openrouter.limits.nvidia/nemotron-3.5-super-vl:free.rpm
- providers.openrouter.limits.nvidia/nemotron-3.5-super-vl:free.tpm
- providers.openrouter.timeout_seconds
- providers.parallel
- providers.privacy.learning_to_cloud
- providers.privacy.posts_to_cloud
- providers.relay.base_url
- providers.relay.caller
- reply_first.cadence_minutes
- reply_first.utc_offset_minutes
- reply_first.window_end
- reply_first.window_start
- routing.chat
- routing.check
- routing.judge
- routing.learn
- routing.post
- routing.quote
- routing.reply
- routing.shiplog
- routing.study
- routing.vision
- ship_log.app_url
- ship_log.chrome
- ship_log.enabled
- ship_log.evening
- ship_log.home_feed
- ship_log.remix
- ship_log.remix_every_hours
- ship_log.shots_dir
- ship_log.utc_offset_minutes
- skills.dir
- system_prompt
- web_dir
- x.handle
- x.refresh_every_minutes
- x_search.backend
- x_search.daily_post_cap
- x_search.enabled
- x_search.every_minutes
- x_search.model
- x_search.per_call
- x_search.queries

## 3. Settings table keys read or written by code

Source: `setting()` / `set_setting()` and direct SQL on `settings` in crates/core/src and crates/server/src. R = read, W = written.

- authors_seeded | R W | crates/core/src/store/authors.rs
- autopilot.posts.off | R W | crates/core/src/store/autopilot.rs (Channel::off_key)
- autopilot.posts.paused | R W | crates/core/src/store/autopilot.rs (Channel::pause_key)
- autopilot.replies.off | R W | crates/core/src/store/autopilot.rs (Channel::off_key)
- autopilot.replies.paused | R W | crates/core/src/store/autopilot.rs (Channel::pause_key)
- home_feed_state | R W | crates/core/src/engine/home.rs
- learning.auto | R W | crates/server/src/learning_sync.rs
- learning.every_minutes | R W | crates/server/src/learning_sync.rs
- learning.studied_at | R W | crates/core/src/store/study.rs
- reach_warned_at | R W | crates/server/src/shiplog.rs
- remix_last_at | R W | crates/server/src/shiplog.rs
- reply_loop_off | R W | crates/core/src/engine/authors.rs
- reply_resumed_at | R W | crates/core/src/store/reads.rs
- x_searches_seeded | R W | crates/core/src/store/searches.rs

Total settings keys: 14

## 4. Keyboard shortcuts (ui/src)

Format: keys | action | component (file)

- ? | open shortcut sheet | useShortcuts (ui/src/shell/useShortcuts.ts)
- G then X | go to /x | useShortcuts (ui/src/shell/useShortcuts.ts)
- G then J | go to /jobs | useShortcuts (ui/src/shell/useShortcuts.ts)
- G then I | go to /jobs (needs you) | useShortcuts (ui/src/shell/useShortcuts.ts)
- Ctrl+K / Cmd+K | toggle command palette | CommandPalette (ui/src/components/CommandPalette.tsx)
- Enter (no Shift) | send message | Composer (ui/src/chat/Composer.tsx)
- Escape | close context panel | ContextPanel (ui/src/ui/ContextPanel.tsx)
- Escape | hide tooltip | Tooltip (ui/src/ui/Tooltip.tsx)
- Escape | cancel draft edit | DraftEditor (ui/src/x/DraftEditor.tsx)
- Escape | revert note text | NowBuilding (ui/src/projects/NowBuilding.tsx)
- Enter / Space | activate focused row | DataTable (ui/src/ui/DataTable.tsx)
- Enter (no Shift) | save rule | RuleRow (ui/src/x/RuleRow.tsx)
- Escape | cancel rule edit | RuleRow (ui/src/x/RuleRow.tsx)
- Backspace | clear code digit, step back | CodeInput (ui/src/ui/CodeInput.tsx)
- ArrowLeft / ArrowRight | move between code digits | CodeInput (ui/src/ui/CodeInput.tsx)
- Arrow keys | move selection in segmented control | SegmentedControl (ui/src/ui/SegmentedControl.tsx)
- ArrowRight / ArrowLeft | swipe decide (Shift+Left ignored) | Swipeable (ui/src/ui/Swipeable.tsx)
- ArrowUp / ArrowDown | move focus between job cards | QueuePage (ui/src/jobs/QueuePage.tsx)
- S | save job | JobCard (ui/src/jobs/JobCard.tsx)
- O | open job posting in new tab | JobCard (ui/src/jobs/JobCard.tsx)
- 1 to 9 | set tracker stage by position | TrackerPage (ui/src/jobs/TrackerPage.tsx)
- Ctrl+Z / Cmd+Z | undo job decision | useJobTriage (ui/src/jobs/useJobTriage.ts)
- Ctrl+Z / Cmd+Z | undo draft discard | useDraftTriage (ui/src/x/useDraftTriage.ts)
- 1 to 9 | choose version by position | StoryCard (ui/src/x/bip/StoryCard.tsx)
- E | edit target version | StoryCard (ui/src/x/bip/StoryCard.tsx)
- R | rewrite target version | StoryCard (ui/src/x/bip/StoryCard.tsx)
- T | retry story | StoryCard (ui/src/x/bip/StoryCard.tsx)
- H | hold or release story | StoryCard (ui/src/x/bip/StoryCard.tsx)
- S | schedule story | StoryCard (ui/src/x/bip/StoryCard.tsx)
- ArrowLeft / ArrowRight | move focus between story cards | StoryCard (ui/src/x/bip/StoryCard.tsx)
- Escape | cancel edit or retry | StoryCard (ui/src/x/bip/StoryCard.tsx)
- Ctrl+Enter / Cmd+Enter | save edit or retry | StoryCard (ui/src/x/bip/StoryCard.tsx)

Total shortcut rows: 32
Listed in ShortcutSheet (ui/src/shell/ShortcutSheet.tsx) but no handler found by grep, so unverified: Q (quote), N (next story), P (previous story), Shift+Left (discard all versions), Enter (approve, then post).

## 5. UI routes (ui/src/App.tsx)


Total: 27

- / (index, NewChat)
- /* (fallback NewChat)
- /c/:id
- /inbox (redirect /jobs)
- /jobs (index, QueuePage)
- /jobs/jobs
- /jobs/learned (redirect /jobs)
- /jobs/profile
- /jobs/queue (redirect /jobs)
- /jobs/runs
- /jobs/tracker
- /projects
- /settings
- /shot/:name
- /skills
- /x (index, Suggestions)
- /x/activity (redirect /x/automation)
- /x/automation
- /x/autopilot (redirect /x/automation)
- /x/build-in-public
- /x/drafts (redirect /x)
- /x/learned (redirect /x/setup)
- /x/performance (redirect /x/posts)
- /x/posts
- /x/queue (redirect /x)
- /x/replies (redirect /x)
- /x/setup

## 6. Command palette places (ui/src/shell/places.ts)

Total: 13 entries (JUMPS: x, j, i)

- / | New chat
- /jobs | Job Manager: Queue | keys: G J
- /jobs/jobs | Job Manager: Jobs
- /jobs/profile | Job Manager: Profile
- /jobs/runs | Job Manager: Runs
- /jobs/tracker | Job Manager: Tracker
- /projects | Projects
- /settings | Settings
- /skills | Skills
- /x | X Manager: Suggestions | keys: G X
- /x/automation | X Manager: Automation
- /x/posts | X Manager: Your posts
- /x/setup | X Manager: Setup
