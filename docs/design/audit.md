# Audit and streamlining plan (2026-12-12)

Read-only audit of `crates/`, `jobs/`, `comma/`, `ui/` (structure only), `docs/`, `asterick.toml` and `C:\coding\relay`. Nothing was built or run; "no caller" means grep found none in `ui/src`, `comma/` or `crates/`. The Rust is in good shape (most big files are half tests). The mess is in three places: model routing (three routers), the job engine (dead features, one-line-200-chars style), and docs.

## 1. Map

| Flow | Owner files | Problem |
|---|---|---|
| X reading | `core/bridge.rs` → HTTP → `jobs/apps/api/src/app.ts` (`/v1/comma/call`) → `bridge.ts` → Comma `lib/tools.ts`, `x-html.ts`; budget in `store/reads.rs` | X cannot read unless the job engine runs. Accept it, but say so in one place. |
| Drafting | `engine/news.rs`, `rank.rs`, `material.rs`, `pipeline.rs`, `write.rs`, `review.rs`, `checks.rs`, `verify.rs`, `seen.rs`; started by `tasks/handlers.rs` and `server/scheduler.rs` | Clean. `engine` is a vague name next to the "job engine". |
| Review, post, verify | `server/routes.rs` (drafts), `xlab/publish.rs`, `xlab/checker.rs`, `xlab/verify.rs`, `store/attempts.rs`, Comma `x-compose.ts` | Draft handlers sit in the catch-all `routes.rs` while replies, autopilot and knowledge have their own files. |
| Replies | `engine/authors.rs`, `engine/reply.rs`, `server/replies.rs`, `store/authors.rs` | Fine. |
| Autopilot | `core/autopilot/{mod,posts,replies,reader}.rs`, `store/autopilot.rs`, `server/autopilot.rs` | Fine. Time window config is written three times (section 2). |
| Learning | `engine/{learn,reflect,voice,eval,guidance,profile}.rs`, `store/{learning,reflect,voice,eval,own_features}.rs`, **`server/learning_sync.rs`, `server/learning_eval.rs`** | Owned twice: orchestration logic lives in the server crate, against the rule in `core/lib.rs`. |
| Providers | `core/providers/*`, `model/{gate,openai}.rs`; Relay `src/*`; `jobs/packages/ai/src/{router,groq,registry}.ts` | Three routers, three sets of limits, keys in three places. Worst scatter in the project. |
| Jobs | `jobs/packages/ai` (agent loop), `jobs/apps/api` (services, runs, watchdog, tunnel), `ui/src/jobs` | `services.ts` (873) and `app.ts` (839) are grab-bags; phone pairing split between `remote.ts` and `server/remote.rs` (documented, acceptable). |
| Comma | `comma/lib/*`, side panel | `page-scripts.ts` + `page-scripts-extra.ts` split by age, not topic. |

## 2. Garbage

**Delete (no caller found)**
- Job engine chat: `/v1/chats*`, `/v1/chats/:id/memory`, `packages/ai/src/chat-agent.ts`, `apps/api/src/chat-transcript.ts` and its test, the `chat` role. Asterick's own chat replaced it. Keep `/v1/memory/global` (used).
- Email alerts: `/v1/alerts/*`, `email-alerts.ts`, its test, the `imapflow` dependency, `email` in settings.
- Fine-tuning leftovers: `/v1/trajectories/*`, `packages/ai/src/trajectories.ts`, `scripts/train_lora.py`, `scripts/bench_local.py`, `scripts/context_ladder.py`, `docs/fine-tune.md`, `data/trajectories.jsonl`. Keep only if the user still plans a LoRA; I would not.
- Endpoints: `/v1/ai/registry`, `/v1/jobs/import`, `/v1/jobs/score`, `/v1/vault*` routes (keep `vault.ts` if the agent uses it); Rust `GET /api/drafts/verify/preview` (`routes.rs:110`).
- `jobs/.github/workflows/ci.yml`: a nested `.github` never runs.
- `jobs/apps/api/src/test-*.ts` (four fake ATS pages mounted in the live app): move to `apps/api/test/fixtures/` and mount only under a `TEST_FORMS=1` flag.
- Old names: `x-applyer` in `app.ts:59-71`, `APPLYER_*` in `env.ts`, `comma/lib/migrate.ts` and its test (the "one release" is over), README lines 138 and 1095.
- Router features nothing calls: `Purpose::Embed`, `Router::embed`, `GeminiClient::embed`, `Purpose::Scene`, `Purpose::JobRead`, `Purpose::JobPrivate`, `job_data_to_cloud`, and the `embed`, `job_read`, `job_private` lines in `asterick.toml`. The job engine never sends traffic through Asterick.
- `LocalPreset` Gemma entries and `autoStart*` settings in `local-llm.ts`/`router.ts` if GLM is the only local model.
- Disk clutter (ignored by git): seven `data/asterick.sqlite.bak-*` beside `data/backups/`, `jobs/data/store.backup-2026-12-02.json`, 1 MB `llama-glm.log`. Keep the two newest backups.

**Docs**: `docs/design` holds 23 files and about 64,000 words; the README is another 12,700.
- Move to `docs/design/done/` (built, history only): `architecture-review.md`, `jobs.md` (it is about durable tasks, not jobs: rename `durable-tasks.md`), `queue-and-post-verify.md`, `learning-and-system.md`, `comma-panel.md`, `comma-panel-polish.md`, `todo-providers.md`, `todo-reply-context.md`, `todo-ai-gateway.md`, `todo-autopilot.md`, `finding-own-posts-win.md`. Delete `queue-audit-2026-12-11.png`.
- Move `motion-engine.md` to the Vider repo.
- Merge the still-open todos (`todo-cloud-workers`, `todo-more-providers`, `todo-viral-playbook`, `todo-knowledge-base`, the unbuilt part of `x-manager-advice-fable`) into one `docs/design/backlog.md`, one paragraph each.
- Keep: `ui-spec.md`, `ui-cleanup.md`, `platform.md`, `harness-core.md`, `trend-engine.md`, `learner-v2.md`, `audit.md`. Add a ten-line `docs/design/README.md` index.
- README: cut to about 300 lines (what it is, how to run, the map above, safety rules). The per-subsystem prose duplicates module docs and goes stale.

**Duplicated or over-built**
- `window_start` / `window_end` / `utc_offset_minutes` appear in `BuildInPublicConfig`, `ReplyFirstConfig` (`server/config.rs`) and `autopilot::Settings`. One `[hours]` table, one `in_window` (already in `autopilot/mod.rs:221`).
- `x-asterick` header written by hand in five Rust places: one constant.
- `Ability` trait (`core/ability.rs`): `JobsAbility` is 26 lines that return a folder path. The trait serves one real implementer. I disagree with `harness-core.md` here: drop `JobsAbility`, pass the jobs skills folder as a second skill root, and keep the trait only because X uses it. Do not add abilities until a second one has Rust code.
- `model::complete` (`model/mod.rs:232`) and `write::complete_json`: `complete` has one caller. Fold it in.
- `jobs/packages/ai/src/registry.ts`: zod schema for a constant table, a `provider` enum with one value, `fallbackModelId` unused by the router. Over-typed.

## 3. Model usage

**What runs where today**
- Rust: every call site sets a `Purpose` (posts, quotes, replies, learning, study) and all of them now reach cloud first. Only `chat` (`agent.rs:129`) is GLM-only, by the privacy rule. Good.
- **Leak 1:** `reply`, `quote` use `relay:fast` and `study` uses `relay:smart`; both Relay routes end in `glm`. A GLM call made by Relay skips Asterick's GPU gate and is logged as cloud. `relay.toml` says this must not happen.
- **Leak 2:** job engine in mode `both` runs `jd_normalize`, `match_score_rubric`, `memory_summarize`, `resume_parse` and `answer_drafting` on GLM first (`router.ts`, `spreadLocal`). That is non-Comma work on GLM. It also has no Gemini and no Claude, and holds its own Groq key in `data/settings.json`.
- **Same model checks itself:** the autopilot "second reader" for replies (`autopilot/replies.rs:215`) uses `Purpose::Reply`, the writer's route, so the model "that did not write the text" is usually the one that did.

**Vision gaps**
- Job agent: `visionModel` is empty, so `router.ts` replaces every screenshot with "[screenshot omitted]". `adapter_recovery` exists to read a screenshot and is blind. Fix: GLM stays the loop driver; a `screenshot` tool result is described by `relay:vision` and returned as text.
- Video and GIF posts: `seen.rs` gives up ("has a video I can't see"). The reader should capture the poster frame (`pbs.twimg.com/*_video_thumb`) and describe it.
- His own posts: `own_features` and `voice.rs` learn from text plus `media_type` only. Describe images of his top posts once (`image_notes` already caches) so the voice profile knows what the picture carried.
- Vider GIFs attached by Asterick: nothing looks at the render. One `relay:vision` check of a frame before autopilot schedules a post with media.
- Bulk news reads staying blind (`seen::unseen`) is right; the picture is described when the story is drafted.

**The split I recommend.** Asterick owns policy; Relay owns providers.
- Asterick router keeps two hop kinds: `glm` (through the gate) and `relay:<route>`. Delete the direct Gemini and Groq clients, `[providers.gemini]`, `[providers.groq]`, their limits, `providers/gemini.rs`, `day.rs` and the per-minute windows in `store/providers.rs`. Keep the guard, the ledger and `served`.
- Relay routes used by Asterick contain no GLM: `cloud`, `vision`, plus a new `fast-cloud`. Asterick adds `glm` itself as the last step.
- Routes: `chat = ["glm"]` until the user lifts the chat privacy rule (his policy and that rule conflict; he must choose). Everything else `["relay:<route>", "glm"]`. New `Purpose::Check` → `relay:claude:haiku` or Groq, never the writer's family.
- Job engine: `ModelRouter` shrinks to two targets, `local` for `browser_agent` and Relay for every other role. Delete `groq.ts` key handling and the mode enum.
- Cost: Relay becomes a hard dependency. Start it from the same script as the job engine and show it in System.

## 4. Readability: the ten places

1. `core/providers/router.rs` (683 lines before tests): after section 3 it loses limits, Gemini, embed; target under 300.
2. `server/routes.rs` (724): move draft handlers to `server/drafts.rs`, learning handlers to `server/learning.rs`; keep sessions, status, events.
3. `server/learning_sync.rs`, `learning_eval.rs`: move the logic to `core/learning/`; leave HTTP and CLI glue.
4. `model::Purpose` is carried in a field called `task`, beside task-queue `Task` and `Labelled::task()`. Rename field and method to `purpose`.
5. `core/xlab`: the name says nothing. Rename `x` (posts, checker, verify, publish); rename `core/engine` to `core/drafting`.
6. `jobs/apps/api/src/services.ts` (873) and `app.ts` (839): split by resource (`routes/{jobs,runs,profile,settings,comma,remote}.ts`), run biome format (lines reach 300 characters).
7. `jobs/packages/ai/src/router.ts`: `targets()` is a five-way nested ternary; becomes a ten-line table after section 3.
8. `comma/lib/page-scripts.ts` + `page-scripts-extra.ts` (1,480): regroup as `page/read.ts`, `page/act.ts`, `page/cursor.ts`.
9. `server/bench.rs` (908) is a one-off benchmark compiled into the server. Move to `crates/server/src/bin/bench.rs` or delete once Relay owns provider choice.
10. `ui/src`: shared pieces live in `components/`, `ui/` and `shell/`; `screens/` holds only Settings and System. After the Opus cleanup: fold `components/` into `ui/` or its feature folder, rename `screens/` to `settings/`, split `api.ts` (707) by workspace as `jobs/api.ts` already is.

## 5. Work packages

| # | Package | Files | Risk | Verify | DB / config |
|---|---|---|---|---|---|
| 1 | Docs tidy: archive, backlog, index, README cut | `docs/`, `README.md` | none | links resolve | no |
| 2 | Job engine deletions (chat, alerts, trajectories, dead endpoints, CI file, old names, test forms behind a flag) | `jobs/`, `comma/lib/migrate*` | low | `pnpm typecheck`, `pnpm test`; one job run; Comma loads | settings: drop `email` |
| 3 | Rust dead routing: `Embed`, `Scene`, `JobRead`, `JobPrivate`, `verify/preview`, header constant, `complete` | `core/model`, `core/providers`, `server/routes.rs`, `asterick.toml` | low | `cargo clippy`, `cargo test`; server starts | config: remove three routes, `job_data_to_cloud` |
| 4 | Stop the GLM leak and add `Purpose::Check` | Relay `relay.toml` (`fast-cloud`), `asterick.toml`, `autopilot/{posts,replies}.rs` | low | ledger shows no relay-served GLM; reader's `served` differs from writer's | config, both repos |
| 5 | Relay-only cloud in Asterick | `core/providers/*`, `store/providers.rs`, `server/config.rs`, UI Providers screen (after Opus) | medium: Relay down means GLM only | router tests; stop Relay and confirm fallback | config: drop `[providers.gemini/groq]`; migration to drop limit windows |
| 6 | Job engine on Relay; GLM only for `browser_agent`; screenshots through `relay:vision` | `jobs/packages/ai/src/{router,registry,groq,loop}.ts`, `settings.ts` | medium | a Greenhouse run end to end; screenshot text in the run log | settings: remove Groq key and mode |
| 7 | Vision for video posters, own-post images, Vider frame check | `comma/lib/x-html.ts`, `engine/seen.rs`, `store/own_features.rs`, `autopilot/posts.rs` | low | a video post card shows a description | maybe one column |
| 8 | Renames and moves: `task`→`purpose`, `xlab`→`x`, `engine`→`drafting`, learning into core, split `routes.rs`, one `[hours]` | `crates/` wide | low, mechanical, large diff: do alone on a quiet tree | clippy, tests | config: `[hours]` |
| 9 | Job engine split and format; Comma page scripts regroup | `jobs/apps/api`, `comma/lib` | low | typecheck, tests, one run | no |
| 10 | UI structure (item 10), after the Opus builder lands | `ui/src` | low | `tsc`, click through | no |

Order matters: 1 to 4 are safe today; 5 and 6 need the user's yes on Relay as a hard dependency and on whether chat may leave GLM.
