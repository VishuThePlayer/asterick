# Routing service: direction

Status: design only, 2026-12-14. For the Opus implementer. Nothing here is built.

Goal: the owner changes which models do which job from the app, sees why each step is or is not
taking work, and never has to hand-edit `asterick.toml` and restart to do it. Today's trigger: GLM
crashes his PC, the reply route ended in `glm`, and the only fix was a toml edit plus a restart.

## 0. What I read, and what I did not

Read: `crates/core/src/providers/config.rs` (routing parts), `router.rs` (struct, `new`, `route`,
`hops`, `only`/`pinned`/`step_hop`, `chat_on_route`, `chat_pinned`, `Usage`), `asterick.toml
[routing]`, `Purpose` in `crates/core/src/model/mod.rs`, `ui/src/screens/Settings.tsx`, the head of
`Providers.tsx`, `crates/server/src/chat.rs` route table, migration 0041.

Not read, so check before relying on it: `guard.rs` bodies, `try_hop`, `KeyBook`, `picker.rs`,
`bench.rs` beyond its struct names, `remote.rs`/`permissions.rs`, the kit components' props, the
CSS tokens in `settings.css`. Where this doc names something from those, it says "check".

Facts found that change the brief:

1. **"The judge never uses glm" is not enforced.** `resolve_with` checks only `BadStep`,
   `PrivateOnCloud`, `NoVision` and `Empty`. The rule holds today only because `JUDGE_ROUTE` and the
   toml happen not to list `glm`. `judge = ["glm"]` in the toml would load. Phase 1 fixes this.
2. **"The checker is never the writer" is a runtime rule**, not a route rule: the caller uses
   `chat_avoiding(request, avoid)` and `chat_on_route` skips the hop whose `hop_key` equals `avoid`.
   A check route with one step that is also the writer leaves no checker at all. Nothing rejects
   that route today.
3. **Bake-off scores are stored nowhere a program can read.** They are in toml comments, a doc
   comment on `REPLY_ROUTE` and `docs/design/model-bakeoff.md`. Suggestions from scores need a table.
4. **A model is only pinnable while some route names it.** `only`/`step_hop` look in `hops()`, which
   is derived from the routes. Once routes can change at run time, removing a model from its last
   route would also remove it from the chat picker. The hop registry must stop being derived from
   the routes (section 2).
5. `main.rs:130`, `shiplog.rs:589` and `bench.rs:271` each call `resolve_with` themselves. Check
   whether `shiplog.rs` builds a second `Router`; if it does, it will not see overrides.
6. `Purpose::ALL` has 12 entries; the brief lists 11 jobs. The twelfth is `Other` (private,
   default `["glm"]`). It gets a locked card like `private_chat`.

## 1. Where routes live

**Decision: a DB table of overrides. The server never writes `asterick.toml`.**

Layers, lowest first:

| Layer | Source | Changed by |
|---|---|---|
| code default | `RoutingConfig::default_route` | a release |
| file default | `asterick.toml [routing]` | the owner, by hand, restart needed (as today) |
| override | `route_overrides` row for that job | the app |
| local-off filter | `routing_flags.local_off` | the app's switch; applied when the table is built, edits no route |

Why not rewrite the toml: the comments are the record of why each route is what it is (the
2026-12-12 invented-airport incident, the bake-off order). A serde round trip drops them, and
`toml_edit` keeps them but leaves comments describing a route the app has since changed. Keeping the
file as "the defaults, with reasons" and the DB as "what he changed in the app" makes Reset mean
something exact: delete the override, the file's route returns.

Backup before every change: every write inserts a `route_revisions` row holding the full `before`
and `after` state (all overrides plus the flag) in the same transaction. That row is the backup and
the undo source. Rows are never updated or deleted.

One more thing for the owner, phase 4: "Copy as TOML" on a card gives the `job = [...]` line to
paste into the file when he wants an override to become the file default. The server still does not
write the file.

An override beats the file. If he edits the toml for a job that has an override, the card shows
"Changed in the app; the file says something else" with the file's route visible under Reset.

## 2. Hot reload

### The table

```rust
// router.rs
pub struct RouteTable {
    pub revision: i64,            // route_revisions.id; 0 = file only
    pub local_off: bool,
    routes: HashMap<Purpose, Arc<[Arc<Hop>]>>,   // already filtered for local_off
    listed: HashMap<Purpose, Vec<HopSpec>>,      // as stored, glm included, for status
}

pub struct Router {
    // was: routes: HashMap<Purpose, Vec<Arc<Hop>>>
    table: std::sync::RwLock<Arc<RouteTable>>,
    hops: Mutex<HashMap<(Provider, String), Arc<Hop>>>,  // the registry, no longer derived
    factory: HopFactory,   // what the `hop_for` closure in `new` captures today:
                           // http, ProvidersConfig pieces, keys, local, local_name
    skips: Mutex<SkipBook>,
    ...
}
```

`std::sync::RwLock<Arc<_>>` is enough: the lock is held only to clone the `Arc`, never across an
await. No new crate (`arc-swap` would also do).

### Rules for the implementer

- **One snapshot per call.** `chat_on_route`, `describe` and `parallel` begin with
  `let table = self.table();` and walk that `Arc` to the end. A swap during a call does not change
  the steps that call tries. `fn route(&self, task) -> &[Arc<Hop>]` cannot keep its signature; make
  it `fn route(&self, table: &RouteTable, task) -> &[Arc<Hop>]`.
- **Hops are reused, never rebuilt.** `swap_routes` asks the registry for each `(provider, model)`
  and builds a hop only when it is new. Check where cooldown state lives: if `KeyBook` keys it by
  key and model (the `Cooling { model, until }` shape suggests so), a swap keeps it. If any state
  sits on `Hop`, reuse is what keeps it. Write the test either way.
- **The registry is the pinnable set.** `hops()`, `only`, `step_hop` and `chat_models` read the
  registry, seeded at start from every code-default route, every file route, `[chat] models` and
  every `[[providers.caps]]` step. A model taken off its last route stays pinnable and stays in the
  picker.
- **Swap is infallible and after the commit.** Order in the service: validate, commit the
  transaction, `router.swap_routes(...)`, emit the event. `swap_routes` only builds in-memory
  values, so the DB and the router cannot disagree.
- **Local off is enforced twice.** The table is built without `Provider::Glm` hops, and `try_hop`,
  `chat_pinned` and `describe_with` refuse a `Glm` hop when `table.local_off`, before touching the
  local client. A route that is empty after the filter returns
  `ModelError::Unavailable("The local model is off, and this work may not leave this machine.")`.
  It never falls through to a cloud step, because there is none on that route.
- **Grep for callers that hold the local client directly** (`gated` in `main.rs:136` and anything
  it is cloned into). The switch only works if they all go through the `Router`. Any that do not
  must read the flag too. Not verified.

```rust
impl Router {
    pub fn table(&self) -> Arc<RouteTable>;
    pub fn swap_routes(&self, revision: i64, routes: &HashMap<Purpose, Vec<HopSpec>>, local_off: bool);
    pub async fn route_status(&self) -> Result<Vec<JobStatus>, StoreError>;   // section 3
}
```

## 3. Server API

New file `crates/server/src/routing.rs`, with `pub fn routes() -> Router<AppState>` merged the way
`chat.rs` does it. `AppState` gains `routing: Arc<RoutingService>`.

```rust
pub struct RoutingService {
    store: Store,
    router: Arc<ModelRouter>,
    file: RoutingConfig,          // the toml layer, as loaded
    privacy: PrivacyConfig,       // from the toml; not editable in the app, on purpose
    write: tokio::sync::Mutex<()>,
}
```

Every write goes through one method: take `write`, load state, compare `base_revision`, build the
proposed full table, `rules::validate`, one transaction (overrides + revision row), swap, emit
`routing_changed { revision }` on the existing `/api/events` stream.

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/routing` | | `RoutingState` |
| `POST /api/routing/check` | `{ changes: { job: [step] } }` | `{ violations, warnings }`, writes nothing |
| `PUT /api/routing` | `{ base_revision, changes: { job: [step] }, source, note? }` | `RoutingState`, or 422 `{ violations }`, or 409 when `base_revision` is stale |
| `DELETE /api/routing/{job}` | `{ base_revision }` | `RoutingState` (override removed) |
| `PUT /api/routing/local` | `{ off: bool, base_revision }` | `RoutingState` |
| `POST /api/routing/{job}/test` | `{ steps?: [step], include_paced?: bool }` | `TestRun` |
| `GET /api/routing/history?limit=50` | | `[Revision]` |
| `POST /api/routing/undo` | `{ revision, base_revision }` | `RoutingState`; a new revision whose `after` is that revision's `before` |
| `GET /api/routing/presets` | | `[Preset]` |
| `POST /api/routing/presets/{id}/preview` | `{ jobs: [job] \| "all" }` | `{ changes, unchanged: [{ job, why }], violations }`, writes nothing |
| `GET /api/routing/suggestions` | | `[Suggestion]` |

One `PUT` for one job or many, so a preset or an undo is one revision and one undo. Applying a
preset or a suggestion is that same `PUT` with the previewed `changes` and `source` set.

Check how `remote.rs` gates settings-level writes from the phone tunnel and put every writing
routing endpoint behind the same gate. If nothing gates them, make these laptop-only.

### Types (serde, mirrored in `ui/src/api.ts`)

```rust
pub struct RoutingState {
    pub revision: i64,
    pub local_off: bool,
    pub jobs: Vec<JobRoute>,
    pub models: Vec<ModelFacts>,      // the registry: one row per step id
    pub boot_notes: Vec<String>,      // overrides dropped at start, section 7
}
pub struct JobRoute {
    pub job: Purpose,
    pub source: RouteSource,          // CodeDefault | File | Override
    pub locked: Option<String>,       // Some(reason) for private_chat and other
    pub may_leave: bool,              // task.may_leave(privacy)
    pub steps: Vec<StepStatus>,       // in order, glm included even when off
    pub file_steps: Vec<String>,      // what Reset returns to
    pub serving: Option<usize>,       // index of the first step that would take work now
    pub needs_local: bool,            // no usable step once glm is removed
    pub addable: Vec<Addable>,        // every registry step: { step, allowed, why_not }
}
pub struct StepStatus {
    pub step: String,
    pub state: StepState,
    pub quota: Option<Quota>,         // { used, limit, window, resets_at } from Limit.rpd / Cap
    pub last_ok: Option<DateTime<Utc>>,
    pub last_error: Option<StepError>,// { at, words } using failure_words()
    pub calls_24h: i64,
    pub failures_24h: i64,
    pub latency_ms: Option<i64>,      // median of the last 20 answered calls; None under 3 calls
    pub skipped: Option<Skipped>,     // { count, last_reason, last_at } since start, this job
    pub score: Option<Score>,         // section 4; None = unmeasured
}
pub enum StepState {
    Ready, NoKey, KeyRefused, Cooling { until }, Capped { window, resets_at },
    QuotaOut { resets_at }, Down { why }, Off, Paced,
}
```

`addable` is what lets the picker grey out a model with the server's own reason, so the UI holds no
copy of the rules.

Where each field comes from: `NoKey`, `KeyRefused`, `Cooling`, `QuotaOut` from what `usage()`
already computes (`ModelUsage`, `KeyUsage`); `Capped` from `cap_lines`; `Down` for the local model
and Relay from their health (check how `useModelDown` and the Relay "not running" fast-fail learn
it); `Off` from the flag; `Paced` for `relay:gemini-web:*`, whose limit is Comma's and is not known
here. `last_error`, `failures_24h` and the latency median need new queries in `store/providers.rs`
over the ledger (check its columns). `skipped` needs the in-memory `SkipBook`, written by
`note_miss` when the miss is `Skipped`.

Honesty rule for `Ready`: it means "has a key and nothing is holding it back", not "was pinged".
The UI shows a filled dot only when `last_ok` is recent and a ring otherwise (section 5).

### Test a route

One tiny call per step, in order, no fallback, nothing posted:

- Uses `router.pinned(step)` with `ChatRequest { task: job, .. }`, a fixed message ("Answer with the
  one word: ok") and a small output budget. The fixed text passes the cloud guard, and the job's own
  `task` keeps the privacy rule in force. `pinned` already honours caps, limits and the ledger.
- A step that is `Capped`, `Cooling`, `QuotaOut`, `NoKey` or `Off` is **not called**; its result is
  that state. A test must not spend the last Relay call of the day to say so.
- **The local model is never started by a test.** If it is not already up, the result is "not
  running; a test does not start it". Loading it is what crashes his PC.
- `relay:gemini-web:*` steps are skipped unless `include_paced` is true, since each one opens a real
  web chat and uses Comma's pace.
- `vision`: `describe_with` on a built-in 8x8 PNG.
- Each call that is made counts as one request against that model's quota, and the UI says so on
  the button's confirm line. One test run at a time (a `tokio::sync::Mutex`); a second gets 409.
- `steps` in the body lets him test a draft before applying it. The draft is validated first.

```rust
pub struct TestRun { pub job: Purpose, pub results: Vec<StepTest> }
pub struct StepTest { pub step: String, pub outcome: TestOutcome, pub ms: Option<i64>, pub words: String }
pub enum TestOutcome { Answered, Failed, NotCalled }
```

### Validation: `crates/core/src/providers/rules.rs`

```rust
pub struct RuleContext<'a> {
    pub privacy: PrivacyConfig,
    pub known: &'a HashSet<String>,     // registry step ids
    pub caps: &'a [Cap],
}
pub fn validate(table: &HashMap<Purpose, Vec<String>>, ctx: &RuleContext) -> Report;
pub struct Report { pub violations: Vec<Violation>, pub warnings: Vec<Violation> }
pub struct Violation { pub rule: Rule, pub job: Purpose, pub step: Option<String>, pub message: String }
```

`validate` always takes the **whole proposed table**, because one rule crosses jobs. A violation
blocks the write. A warning is shown and does not block.

| Rule | Check | Kind |
|---|---|---|
| `BadStep` | parses as `HopSpec` (existing) | violation |
| `Empty` | at least one step (existing) | violation |
| `PrivateOnCloud` | no cloud step unless `task.may_leave(privacy)` (existing) | violation |
| `Locked` | `private_chat` and `other` take no override at all; their route is `["glm"]` | violation |
| `NoVision` | `vision` has no `glm` or `groq` step (existing) | violation |
| `JudgeLocal` | `judge` has no `glm` step (**new**) | violation |
| `NoChecker` | for every step `s` on `reply`, `quote`, `post` or `shiplog`, `check` minus `s` is not empty. In practice: `check` has two different models, or its one model writes nothing (**new**) | violation |
| `Duplicate` | a step appears once per route (**new**) | violation |
| `Unknown` | every step is in the registry (**new**; app writes only, phases 1 to 3) | violation |
| `CheckerLeads` | `check[0]` equals the first step of a writer route: the checker will be skipped for that writer every time | warning |
| `PacedOnBusyJob` | a `relay:gemini-web:*` step on `check` or `judge`, which run per candidate; Comma paces it | warning |
| `AllCapped` | every step of the route has a cap that applies to this job; the route can run dry | warning |
| `OneStep` | a route with a single step and no fallback (not for the locked jobs) | warning |

`JudgeLocal`, `NoChecker` and `Duplicate` also become `RoutingError` variants and run inside
`resolve_with`, so the toml is held to the same rules at start. The current toml passes all three
(checked by eye: `judge` has no `glm`; `check` is Flash, Flash-Lite, Sonnet, Haiku).

Privacy exceptions (`posts_to_cloud`, `learning_to_cloud`, `chat_to_cloud`) stay in the toml and
have no endpoint. The app can order and trim the models a job uses; it cannot widen what may leave
the machine.

## 4. The intelligent part, kept honest

No model call decides anything here. Presets are pure functions, suggestions are threshold rules
over the ledger, and every one shows the numbers it used.

### Facts the server may use

- Availability and state: `StepState`.
- Failure rate: `failures_24h / calls_24h`, only when `calls_24h >= 5`.
- Latency: the median above, only when 3 or more answered calls.
- Caps and quota: `Quota`.
- Cost class, a fixed table per provider, a fact and not a score: `local` (glm), `free`
  (gemini, groq, openrouter `:free`), `paced` (`relay:gemini-web:*`), `plan` (`relay:claude:*`,
  shares his Claude plan).
- Scores: `model_scores` rows only.

### Scores

```rust
pub struct Score { pub value: f64, pub kind: String, pub measured_on: NaiveDate, pub drafts: Option<i64>, pub source: String }
```

- `asterick bench providers` writes one row per contestant at the end of a run (`kind` = the work it
  benched). `asterick calibrate` writes `kind = "judge"` rows if it produces one number per step;
  I did not find where it stores results, so check, and leave judge scores out if it has none.
- Seed in a store function, not in the migration: the five numbers of 2026-12-13 for `kind =
  "reply"` (`relay:claude:sonnet` 6.0, `relay:claude:opus` 6.15, `relay:gemini-web:Neon` 5.92,
  Nemotron 5.48, `groq:openai/gpt-oss-120b` 3.35), `source = "bake-off 2026-12-13"`, `drafts` null.
  Confirm them against `docs/design/model-bakeoff.md` first; the doc is the source, the toml comment
  is a copy.
- A score applies to a job only when `kind` matches: reply scores rank `reply` and `quote`, nothing
  else. A writing score never ranks `check` or `judge`.
- A step with no row is `score: None` and the UI prints "unmeasured". It is never given a number, a
  rank or a guessed position. A row older than 30 days still shows, with its date.

### Presets: `crates/core/src/providers/presets.rs`

```rust
pub fn apply(preset: PresetId, job: Purpose, steps: &[String], facts: &Facts) -> PresetOutcome;
pub enum PresetOutcome { Changed(Vec<String>), Unchanged { why: String } }
```

Every preset reorders or removes steps already on the route. None adds a model. The result goes
through `validate` like any edit, and a preview with a per-job diff is shown before it is applied.

| Preset | What it does | Leaves unchanged, saying why |
|---|---|---|
| No local model | one job: removes `glm` from that job. All jobs: turns on the local-off switch (below) instead of editing eleven routes | a job with nothing but `glm` |
| Free first | stable sort by cost class: `free`, `paced`, `plan`, `local` | locked jobs; a route already in that order |
| Best quality | measured steps first by score, highest first; unmeasured steps after them in their present order, labelled | a job with fewer than two measured steps ("no measurements for this job"); `check`, `judge` unless judge scores exist |
| Claude saver | moves `relay:claude:*` after every other cloud step, before `glm` | a route that is only Claude, such as `shiplog` today |

### Suggestions: `crates/core/src/providers/suggest.rs`

```rust
pub struct Suggestion {
    pub id: String,                  // kind + job + step + day, stable for dismissal
    pub job: Purpose, pub kind: SuggestionKind, pub title: String,
    pub evidence: Vec<Evidence>,     // { label, value }: the real numbers
    pub changes: HashMap<Purpose, Vec<String>>,   // what Apply would PUT; empty = advice only
}
```

| Kind | Fires when | Proposes |
|---|---|---|
| `Failing` | `calls_24h >= 5` and half or more failed | move the step below the next healthy one |
| `NoKey` | step is `NoKey` or `KeyRefused` | remove it (advice: or set the key) |
| `RunsDry` | step hit its day cap or quota on 3 of the last 5 days | move it lower, or advice to add a step after it |
| `NoFallback` | one usable step left on a route right now | advice only |
| `BetterMeasured` | two measured, `Ready` steps of the same `kind`, the lower one scores 0.3 or more higher | swap them, citing both scores and dates |
| `Slow` | `chat` only: first step's median is over 3 times the second's, both with 10+ calls | swap |
| `CheckerLeads` | the validation warning of that name | move that step down the `check` route |

A suggestion is never applied on its own. Dismissal is stored in `localStorage` by `id`; a new day
or new numbers make a new `id`.

### Auto-skip, shown

The router already passes over a step that is down, capped, cooling or out of quota. The card shows
it: `serving` marks the step that would take the next call, the steps above it are dimmed with
their reason, and `skipped` gives "passed over 14 times since start: day cap reached".

### Local model off

`PUT /api/routing/local { off: true }` sets `routing_flags.local_off`, writes a revision and swaps
the table. No route is edited, so turning it back on restores every route exactly.

- With it on, every `glm` step shows `Off` and is never called (section 2).
- Before turning it on, the UI lists the jobs with `needs_local` ("These stop until the local model
  is back on: Private chat, Anything else, ...") and asks once. Those jobs fail with a clear
  message; they do not move to the cloud.
- It does not stop or unload the model process. `ModelControls` on the System section does that;
  link to it from the switch. Check whether turning the switch on should also call the same stop
  action; that is the owner's decision, ask him.

## 5. The UI

### Where

`ui/src/screens/Settings.tsx` has a left section list: Providers, System, Phone access, Never
mention. Add **Routing** second, hash `#routing`. On the Providers section, change the line "routes
and limits in the settings file" to link to it. New folder `ui/src/routing/`.

### Layout

```
Routing                                             Local model  [ on | OFF ]   History
The order each job tries its models. The first one that can take the work does.

[ Presets: No local model · Free first · Best quality · Claude saver ]   apply to: [ this job v ]

  2 suggestions  ▸  Nemotron failed 6 of 9 reply calls today. Move it below Flash?  [Apply] [Not now]

Replies ─────────────────────────────────────────────────── changed in the app
Writes reply options to someone else's public post.

  1 ○  Sonnet            relay:claude:sonnet       day cap reached, back at 05:30      6.0   ⋮⋮  ×
  2 ●  Neon (web)        relay:gemini-web:Neon     taking the work · paced by Comma    5.92  ⋮⋮  ×
  3 ◌  Flash             gemini:gemini-3.5-flash   ready, not called today             unmeasured
  4 ◌  Flash-Lite 3.1    gemini:gemini-3.1-...     ready · 410 ms                      unmeasured
  + Add a model

  [ Test route ]  [ Reset to file ]                      1 moved, 1 removed   [ Discard ] [ Apply ]
```

### What makes it Asterick's and not a generic settings page

- **The route is a ladder, not a list of pills.** A thin vertical rail runs down the left of the
  steps with the position number on it. The step that is serving holds the one filled marker on the
  rail, and the rail above it is drawn faint, so "where the work lands right now" reads at a glance
  without reading a word.
- **Three marks, no traffic lights.** Filled dot: answered recently and is taking the work. Ring:
  nothing holds it back, not proven today. Open ring with a slash: will not take work, with the
  reason beside it. Colour comes from the tones `Providers.tsx` already uses (`attention`,
  `danger`); the mark's shape carries the meaning, so it reads in both themes and without colour.
- **The why line is a sentence from the server's state**, built in `words.ts`: "day cap reached,
  back at 05:30", "cooling down after a 429, 40 s", "no key set", "local model is off". The normal
  state prints little, as `modelState` in `Providers.tsx` already does.
- **Type:** model name in the UI face, step id small in Geist Mono, the purpose line in Source
  Serif 4 if the other settings sections use it for explanatory lines (check `settings.css`). Use
  the existing tokens; add no new colours, no gradient cards, no icon in a tinted circle.
- **Motion from the kit:** rows settle with the durations and easings in
  `ui/src/kit/arc/motion-tokens.ts`; the serving marker glides between rows with a shared
  `layoutId`, the way `Selection` glides in the settings nav. Respect reduced motion as the kit
  does (check `ui/src/ui/motion.ts`).
- **Locked cards are quiet.** `Private chat` and `Anything else` sit in a folded "Stays on this
  machine" group (`Accordion`), one line each, no handles, no picker.

### Reuse from the kit (check props before use)

`kit/arc`: `Accordion`, `Alert`, `Popover` (the model picker), `StepLog` (test results, one line per
step as it returns), `Timeline` (history), `Switch` or `SegmentedControl` (local model),
`ToastStack`, `Meter` (quota in the row's detail). `ui`: `Sheet` (history), `Button`, `Tooltip`,
`Skeleton`, `Dialog` (the local-off confirm).

### Drag

Use `Reorder.Group` / `Reorder.Item` from `motion`, which is already a dependency: one axis, one
list per card, and it shares the kit's motion. Add keyboard moves ourselves, which the reducer
makes trivial: Alt+Up / Alt+Down on a focused row, with an `aria-live` line ("Flash moved to 2 of
5"), and a move-up / move-down pair in the row's menu for touch. If `Reorder` misbehaves on the
phone layout, switch to `@dnd-kit/core` + `@dnd-kit/sortable` (keyboard sensor and announcements
built in); the reducer and the tests do not change.

### Editing model

A card holds a **draft**. Dropping a row changes the draft only. A bar appears with the diff in
words, `Discard` and `Apply`. On each draft change the UI calls `POST /api/routing/check`
(debounced) and prints violations in the bar; `Apply` is disabled while there are any. Nothing
reaches the router until `Apply`, since it changes what the autopilot does on its next call.
A `routing_changed` event with a draft open keeps the draft and says "routes changed elsewhere;
your edit is based on an older version" with `Rebase`.

### Components

| File | Holds |
|---|---|
| `routing/RoutingPage.tsx` | query, event subscription, the page header, groups |
| `routing/LocalSwitch.tsx` | the switch, the `needs_local` confirm, link to System |
| `routing/PresetBar.tsx` | presets, scope, `PresetPreview` (diff per job) |
| `routing/SuggestionStrip.tsx` | suggestions with their evidence |
| `routing/JobCard.tsx` | purpose line, source badge, draft bar, actions |
| `routing/StepLadder.tsx`, `StepRow.tsx`, `StepMark.tsx` | the rail, a row, the three marks |
| `routing/ModelPicker.tsx` | `addable` in a `Popover`, disabled rows show `why_not` |
| `routing/TestRun.tsx` | the test confirm line and results |
| `routing/HistorySheet.tsx` | revisions, each with `Undo this` |
| `routing/draft.ts` | the reducer and selectors, pure |
| `routing/words.ts` | purpose lines, why lines, diff sentences, pure |
| `routing/routing.css` | styles |

Purpose lines (`words.ts`):

| Job | Title | Line |
|---|---|---|
| `chat` | Chat | Answers you in the chat page when the model is set to Auto. |
| `post` | Posts | Drafts a post from a story. |
| `shiplog` | Project posts | Writes about your own projects: ship log, episodes, the weekly post. |
| `reply` | Replies | Writes reply options to someone else's public post. |
| `quote` | Quotes | Writes quote posts of someone else's public post. |
| `learn` | Learning | Reads what you approved and rejected to learn your style. |
| `study` | Voice study | Reads your public posts to describe how you write. About once a week. |
| `check` | Second reader | Decides if a post is worth a reply, then fact-checks the draft. Never the model that wrote it. |
| `judge` | Reviewer | Scores a draft against posts whose outcome is known. Never the local model. |
| `vision` | Pictures | Describes an image in a public post. |
| `private_chat` | Private chat | Chats you locked to this machine. Local model only. |
| `other` | Anything else | Work that did not say what it is for. Treated as private. |

## 6. Code direction

### Migration `crates/core/migrations/0045_routing.sql` (user_version 44 to 45)

Register it in `store/migrations.rs` after `0044_chat_mode.sql`. Use the timestamp format the other
tables use (check one).

```sql
-- Routes the owner changed in the app. A job with no row uses asterick.toml, then the code default.
CREATE TABLE route_overrides (
    task TEXT PRIMARY KEY,      -- Purpose::as_str
    steps TEXT NOT NULL         -- JSON array of route steps, in order
);

-- Switches that apply to every route. 'local_off' = '1' leaves the local model out everywhere.
CREATE TABLE routing_flags (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Every change, never edited: the backup and the undo source.
CREATE TABLE route_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    source TEXT NOT NULL,       -- manual | reset | undo:<id> | preset:<id> | suggestion:<kind>
                                -- | local-off | local-on | boot-drop
    note TEXT,
    before TEXT NOT NULL,       -- JSON { "overrides": { task: [step] }, "local_off": bool }
    after TEXT NOT NULL
);

-- Measured scores only. A model with no row is unmeasured.
CREATE TABLE model_scores (
    step TEXT NOT NULL,
    kind TEXT NOT NULL,         -- the work measured: reply, post, judge
    score REAL NOT NULL,
    drafts INTEGER,             -- how many drafts the mean is over, when recorded
    measured_on TEXT NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (step, kind, measured_on)
);
```

### Rust files

| File | Change |
|---|---|
| `core/src/providers/config.rs` | `RoutingError::{JudgeLocal, NoChecker, Duplicate}`; `resolve_with` calls the shared checks; `RoutingConfig::steps(&self) -> HashMap<Purpose, Vec<String>>` (file layer with code defaults filled in); `RoutingConfig::overlaid(&self, overrides)` |
| `core/src/providers/rules.rs` (new) | `validate`, `Rule`, `Violation`, `Report`, `RuleContext` |
| `core/src/providers/presets.rs` (new) | `PresetId`, `apply`, `CostClass`, `cost_class(&HopSpec)` |
| `core/src/providers/suggest.rs` (new) | `suggest(&[JobRoute], &Facts) -> Vec<Suggestion>` |
| `core/src/providers/router.rs` | `RouteTable`, `table()`, `swap_routes`, the registry, `HopFactory`, `SkipBook`, `route_status`, the local-off refusals. Consider moving the new status code to `providers/router/status.rs` beside `picker.rs`; `router.rs` is 3,000 lines |
| `core/src/store/routing.rs` (new) | `overrides()`, `flags()`, `write_revision(tx, ...)`, `revisions(limit)`, `revision(id)`, `scores()`, `record_score(...)` |
| `core/src/store/providers.rs` | ledger queries: last error per step, 24 h calls and failures, latency median, capped days |
| `server/src/routing.rs` (new) | `RoutingService`, handlers, `routes()` |
| `server/src/main.rs` | after `resolve_with`: load overrides and flag, validate, drop bad overrides (section 7), build the `Router` from the overlaid table, build `RoutingService` |
| `server/src/routes.rs` | `AppState.routing`, merge `routing::routes()` |
| `server/src/bench.rs` | write `model_scores` rows at the end of a run |
| `server/src/shiplog.rs` | use the shared router or the overlaid table (finding 5) |

### UI files

`ui/src/routing/*` as listed, `ui/src/api.ts` (types and `api.routing.*`), `Settings.tsx` (the
section), `Providers.tsx` or `Settings.tsx` (the link), `ui/tests/routing.test.ts`.

```ts
// routing/draft.ts
export type Draft = { base: number; steps: Record<Job, string[]>; server: Record<Job, string[]> };
export type Action =
  | { type: "move"; job: Job; from: number; to: number }
  | { type: "add"; job: Job; step: string; at?: number }
  | { type: "remove"; job: Job; step: string }
  | { type: "discard"; job: Job }
  | { type: "preset"; changes: Partial<Record<Job, string[]>> }
  | { type: "synced"; revision: number; server: Record<Job, string[]> };
export function reduce(draft: Draft, action: Action): Draft;
export function dirty(draft: Draft, job: Job): boolean;
export function diff(before: string[], after: string[]): { moved: number; added: string[]; removed: string[] };
export function changes(draft: Draft): Partial<Record<Job, string[]>>;   // the PUT body
export function stale(draft: Draft, revision: number): boolean;
```

### Tests

Rust, `rules.rs` (one or more per rule):

- `a_step_that_is_not_a_provider_is_refused`
- `an_empty_route_is_refused`
- `a_private_job_may_not_name_a_cloud_step` (post with `posts_to_cloud` off, learn, other)
- `a_job_with_its_exception_may_name_a_cloud_step`
- `private_chat_takes_no_override_even_one_that_says_glm`
- `other_takes_no_override`
- `vision_may_not_name_glm_or_groq`
- `the_judge_may_not_name_glm`
- `a_check_route_of_one_model_that_also_writes_is_refused`
- `a_check_route_of_one_model_that_writes_nothing_is_allowed`
- `changing_a_writer_route_can_break_the_check_route` (the cross-job case)
- `a_step_twice_on_one_route_is_refused`
- `a_step_the_registry_does_not_know_is_refused`
- `a_checker_that_leads_a_writer_route_is_a_warning_not_a_refusal`
- `gemini_web_on_check_or_judge_is_a_warning`
- `a_route_whose_every_step_is_capped_is_a_warning`
- `the_file_in_the_repo_passes_every_rule` (parse the real `asterick.toml`)

Rust, `config.rs`: `the_file_is_held_to_the_judge_rule`, `the_file_is_held_to_the_checker_rule`,
`an_override_replaces_the_file_route_and_only_that_job`.

Rust, `router.rs` (wiremock, like the existing ones):

- `a_call_in_flight_finishes_on_the_route_it_started_with` (slow first step, swap, assert the old
  second step answers)
- `the_next_call_after_a_swap_uses_the_new_route`
- `a_cooling_key_is_still_cooling_after_a_swap`
- `with_local_off_the_local_model_is_never_called` (a counting local client, route `[cloud, glm]`,
  cloud down)
- `with_local_off_a_private_job_fails_and_no_cloud_request_is_made` (zero requests on the mock)
- `with_local_off_a_chat_pinned_to_glm_is_refused`
- `turning_local_back_on_restores_the_route`
- `a_model_off_every_route_is_still_pinnable`
- `a_skipped_step_is_counted_with_its_reason`
- `the_checker_still_avoids_the_writer_after_a_swap`

Rust, `store/routing.rs`: `a_change_writes_the_before_and_after`, `revisions_are_newest_first`,
`an_unmeasured_model_has_no_score`.

Rust, `server/src/app_tests.rs`:

- `get_routing_lists_every_job_with_its_source`
- `put_with_a_stale_revision_is_409_and_changes_nothing`
- `put_that_breaks_a_rule_is_422_and_changes_nothing` (assert no revision row, router table same)
- `put_private_chat_is_422`
- `reset_returns_the_file_route`
- `undo_restores_the_state_before_that_revision_as_a_new_revision`
- `undo_to_a_state_that_no_longer_passes_is_refused`
- `an_override_that_fails_at_start_is_dropped_and_noted`
- `test_route_does_not_call_a_capped_step`
- `test_route_does_not_start_the_local_model`
- `a_preset_preview_writes_nothing`

Rust, `presets.rs` and `suggest.rs`: `free_first_keeps_the_order_within_a_class`,
`best_quality_leaves_unmeasured_models_after_measured_ones_in_place`,
`best_quality_does_nothing_with_fewer_than_two_measured`, `a_reply_score_never_orders_the_check_route`,
`claude_saver_leaves_a_claude_only_route`, `no_preset_adds_a_model`,
`every_preset_result_passes_validation` (over the repo toml), `four_calls_are_too_few_to_call_a_model_failing`,
`better_measured_needs_both_scores_and_names_them`, `a_suggestion_never_proposes_a_route_that_breaks_a_rule`.

UI, `ui/tests/routing.test.ts` (`node --test ui/tests/`): move up, down, to the same place (no
change, not dirty); add at the end and at an index; add a step already there is a no-op; remove;
remove the last step leaves an empty draft that `changes` still reports; discard; `diff` counts
moved, added, removed; `changes` lists only dirty jobs; `synced` with no draft takes the server's
routes; `synced` with a dirty job keeps the draft and `stale` is true; a preset touches only its
jobs; `words.ts` why lines for each `StepState`, and "unmeasured" for a null score.

### Phases

1. **Change routes from the app.** Rules (with the three new `RoutingError`s), migration 0045,
   store, `RouteTable` and swap, registry, local-off, `RoutingService`, `GET`/`check`/`PUT`/
   `DELETE`/`local`/`history`/`undo`. UI: the section, cards, ladder with the states that `usage()`
   already gives, reorder, add, remove, apply, reset, history, the local switch. This alone covers
   what happened today.
2. **Live status and Test route.** Ledger queries, `SkipBook`, `last_error`, medians, the serving
   marker's glide, `POST .../test`, `TestRun`.
3. **Presets and suggestions.** `model_scores` writes from `bench` (and `calibrate` if it has a
   number), the seed, presets with preview, suggestions.
4. **Later, only if asked.** Copy as TOML; add a model by id (must answer a test call before it
   joins the registry); edit Relay caps from the card.

Each phase ends with `cargo test`, `node --test ui/tests/`, `npm run typecheck`, and a look at the
real page in both themes.

## 7. Risks

| Risk | What holds it |
|---|---|
| A route changes while the autopilot is mid-run | Each model call walks one table snapshot to its end. A reply's write, check and judge are separate calls and may straddle a change; that is safe because the checker-is-not-the-writer rule is applied per call through `avoid`, and the judge and privacy rules hold for every table that validation lets in. Revisions carry a time, so a draft can be matched to the route that made it. Do not add a "pause the autopilot to change routes" step; it is not needed. |
| A private job reaches the cloud through the UI | Four layers. `validate` refuses the write (`PrivateOnCloud`, `Locked`). `addable` greys the model out with the reason. Privacy exceptions have no endpoint. And the router's own guard (`refusal`, `guard::for_cloud`) still runs on every call, unchanged, so a bad table could not send private text anyway. Tests assert zero cloud requests, not just an error. |
| Local off silently moves private work to the cloud | It cannot: the filter only removes steps. An emptied route fails with a plain message, and the confirm lists those jobs first. |
| The toml loses its comments | The server never opens the toml for writing. |
| The toml and the DB disagree in a confusing way | The card's source badge, the file's route shown under Reset, and "Copy as TOML". |
| An override stops being valid (he turns a privacy exception off in the toml; a model leaves the file) | At start, validate file + overrides. For each violation drop that job's override, write a `boot-drop` revision with the reason, and show it in `boot_notes` as an `Alert`. A bad override never stops the server from starting; a bad toml still does, as today. |
| Two tabs, or the laptop and the phone, edit at once | `base_revision` and 409; the single `write` mutex. |
| "Test route" costs real quota or starts GLM | Not-called states are not called; the local model is never started by a test; paced steps are opt-in; the confirm line says how many calls it will make. |
| Suggestions look smarter than they are | Thresholds with minimum sample sizes, evidence printed on every one, "unmeasured" printed for every model without a row, scores used only for the kind of work they measured, nothing applied without a click. |
| `router.rs` grows further | New status and table code goes in `providers/router/` beside `picker.rs`. |
| An undo restores a state that now breaks a rule | Undo is a normal write and is validated; the refusal names the rule. |

## Open questions for the owner

1. Should "Local model off" also stop the running model process, or only stop routing to it?
2. May the phone (remote mode) change routes, or only the laptop?
3. `Best quality` for `post` and `shiplog`: there is no post bake-off in the table yet. Run one, or
   leave the preset off for those jobs until there is?
