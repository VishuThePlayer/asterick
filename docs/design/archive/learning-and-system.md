# Learning sync, system view and speed (Fable)

Design only. Tokens, type, status language and motion come from `ui-spec.md`; nothing here adds a new token.

Facts this design rests on, checked on this laptop on 2026-12-11:

- The workspace forbids `unsafe` (`Cargo.toml`), so raw PDH calls through the `windows` crate are out.
- `nvidia-smi --query-compute-apps` reports `[N/A]` for per-process memory (WDDM), so per-process GPU numbers must come from the Windows GPU counters.
- Both GPU counter sets exist and work. A fresh `Get-Counter` call on them costs about 1.1 s of CPU each time (579 instances to expand). The same data through WMI costs about 31 ms of CPU per sample (about 0.3 s wall).
- The job engine calls llama-server on port 8080 directly, so it never passes through the Rust gate. llama-server runs with `-np 1` and without `--metrics`.
- The job engine's watchdog (`jobs/apps/api/src/watchdog.ts`) starts `nvidia-smi` and `powershell` every 3 s.
- In chat, every tool step is a separate generation, so the 15 s pause is paid before every step of one reply.

Not checked: the `wmi` crate's API in this workspace, and whether this llama.cpp build serves `/slots` by default. Build steps 5 and 7 check them.

## 1. Learning sync

### Decisions

- **"Learn now" with fewer than 10 new decisions:** refresh the stats lessons, skip the model review, and report "Needs N more decisions". There is no force option: `MIN_EVENTS` is what stops a rule being learned from three swipes.
- **Job Manager:** no control yet. Job learning does not exist, and a sync button over nothing would mislead. The control is built as a shared `LearningSync` component so the Job Manager can mount it when job learning lands, with the same response shape at `/api/jobs/learning/sync`.
- **The manual run resets the timer.** The next automatic run is one interval after the last run of either kind.

### Storage (migration `0013_learning_sync.sql`)

```sql
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE learning_syncs (
    id             INTEGER PRIMARY KEY,
    trigger        TEXT NOT NULL,      -- 'auto' | 'manual'
    started_at     TEXT NOT NULL,
    finished_at    TEXT,
    outcome        TEXT,               -- 'learned' | 'no_changes' | 'waiting' | 'failed'
    reviewed       INTEGER NOT NULL DEFAULT 0,  -- decisions the model saw
    pending        INTEGER NOT NULL DEFAULT 0,  -- unreviewed decisions left afterwards
    rules_added    INTEGER NOT NULL DEFAULT 0,  -- new "Noticed" candidates
    rules_promoted INTEGER NOT NULL DEFAULT 0,  -- candidates that went live
    rules_retired  INTEGER NOT NULL DEFAULT 0,
    stats_active   INTEGER NOT NULL DEFAULT 0,
    error          TEXT
);
```

- Settings keys: `learning.auto` (`true`, the default) and `learning.every_minutes` (`30`, the default; allowed values 15, 30, 60, 180, 360).
- `learning_runs` stays as it is: it remains the review cursor.
- `apply_review` returns counts (added, promoted, retired) instead of only the promoted ids.
- Keep the newest 200 `learning_syncs` rows. A row left with no `finished_at` at startup is closed as `failed`, "Asterick stopped during the run".

### API

| Method and path | Body | Returns |
|---|---|---|
| `GET /api/learning/sync` | – | `SyncStatus` |
| `PUT /api/learning/sync/settings` | `{ "auto": bool, "every_minutes": 15\|30\|60\|180\|360 }` | `SyncStatus`; 422 for any other interval |
| `POST /api/learning/sync` | – | 202 and `SyncStatus`. If a run is already active it returns that run with `"already_running": true` and starts nothing. |

```json
{
  "auto": true,
  "every_minutes": 30,
  "min_events": 10,
  "pending": 4,
  "state": "idle",
  "behind": null,
  "run": null,
  "last": {
    "trigger": "auto", "started_at": "…", "finished_at": "…", "outcome": "learned",
    "reviewed": 14, "rules_added": 2, "rules_promoted": 1, "rules_retired": 0,
    "stats_active": 5, "error": null
  },
  "last_learned_at": "…",
  "next_run_at": "…",
  "already_running": false
}
```

- `state` is `idle`, `stats` (refreshing stats lessons), `queued` (waiting at the GPU gate), `cooling` (the gate's pause) or `reviewing` (the model is generating).
- `behind` is the label of the generation holding the gate, for example "Drafting a story"; it is set only when `state` is `queued`.
- `run` is `{ "trigger", "started_at", "reviewing": 14 }` while a run is active.
- `next_run_at` is null when auto is off.
- `/api/events` gains `{"type":"learning"}` on every state change; the UI refetches `GET /api/learning/sync` and, when a run ends, the rules.

### Outcomes

| Situation | Outcome | Model call |
|---|---|---|
| 0 new decisions | `waiting` | No |
| 1–9 new decisions | `waiting` | No |
| 10 or more, review changes rules | `learned` | Yes |
| 10 or more, review proposes nothing or its output is unusable | `no_changes` | Yes |
| Store or model error | `failed`, with the first error line | Maybe |

Stats lessons are refreshed in every case, before the review.

### Concurrency

One `LearningSync` service in `scheduler.rs` owns the work. The loop and the POST handler both call it; neither calls `learn_once` directly.

- It holds a `tokio::sync::Mutex` taken with `try_lock`. If the lock is held, the caller gets the active run back. This is the only guard needed, because every path goes through the service.
- The POST handler spawns the run and returns 202 at once; it never holds the HTTP request open for a generation.
- The loop sleeps until `next_run_at` and also wakes on a `watch` channel that fires when settings change or a run ends. With auto off it waits on the channel alone.
- After a restart, an overdue run waits 2 minutes, so a restart does not start generating at once (the same rule as `engine_loop`).

### Showing a manual run queued behind other model work

The review goes through the gate as a **user** lane request labelled "Learning review" when the trigger is manual, and as a **background** request when it is automatic (lanes are defined in section 3). The service reads the gate's snapshot to fill `state` and `behind`:

- its entry is in the gate's waiting list: `queued`, with `behind` set to the running entry's label;
- its entry is next but the pause is running: `cooling`;
- its entry is running: `reviewing`.

### UI

A sync bar at the top of X Manager → Learned, above "Style". It is a ruled 44 px row, not a card.

```
[dot] Learned 2 rules · 12 min ago · next in 18 min        Auto [switch] [Every 30 min v]  [Learn now]
```

- **Left:** `StatusDot` plus the status line (14/20, `--text`; times and counts in Geist Mono 12/16, `--text-2`).
- **Right:** `Switch` labelled "Auto", a 28 px `Select` (Every 15 min, 30 min, 1 hour, 3 hours, 6 hours; hidden when auto is off), then a 32 px secondary `Button` with the `RefreshCw` icon, "Learn now". It is secondary because the page's accent button is "Add".
- Settings save on change, with no save bar. On failure the control reverts and a danger toast shows the error.
- Under 640 px the controls wrap to a second row.
- Command palette, Actions group: "Learn now".

| State | Dot | Status line | Button |
|---|---|---|---|
| Never run | Hollow neutral | "Not run yet · next in 18 min" | Learn now |
| Idle, last run learned | Accent check | "Learned 2 rules, 1 now live · 12 min ago · next in 18 min" | Learn now |
| Idle, last run made no changes | Neutral square | "Reviewed 14 decisions, no changes · 12 min ago · next in 18 min" | Learn now |
| Idle, waiting for decisions | Hollow neutral | "Needs 6 more decisions · stats lessons refreshed 2 min ago" | Learn now |
| Idle, nothing new | Hollow neutral | "Nothing new since the last review · next in 18 min" | Learn now |
| Auto off | As the last run | "… · automatic learning is off" | Learn now |
| Refreshing stats | Info, pulsing | "Refreshing stats lessons…" | Spinner, disabled |
| Queued | Hollow neutral | "Queued behind: Drafting a story" | Spinner, disabled |
| Cooling | Hollow neutral | "Starts in 9 s · the GPU is cooling" | Spinner, disabled |
| Reviewing | Info, pulsing | "Reviewing 14 decisions… 0:12" | Spinner, disabled |
| Failed | Danger cross | "Failed: <first error line> · 12 min ago" | Try again |

- "Needs N more decisions" uses `min_events − pending`.
- Retired rules are appended when present: "Learned 2 rules, retired 1".
- When a manual run ends, one toast repeats the outcome ("Learned 2 rules, 1 now live", or "Needs 6 more decisions. Stats lessons refreshed."). Automatic runs never toast; they already post a "Learned" row to the stream.
- **Motion:** the status line cross-fades in 120 ms; the button's spinner replaces its icon at fixed width; new or changed rule rows get an accent-soft background that fades over 240 ms; the pulse is the standard 1.6 s. Reduced motion keeps the fades and stops the pulse and spinner rotation.
- **Accessibility:** the status line is `aria-live="polite"`; the switch is labelled "Learn automatically"; the countdown text updates once a minute, not every second, except during cooling.

## 2. System view

### Where it lives

Settings gets its real layout from `ui-spec.md` (section list on the left, 720 px column), and the section the spec calls "Watchdog" becomes **System**, at `/settings#system`. It holds the live view first and the watchdog limits below. The sidebar's Model dot keeps linking to `#models`; its tooltip adds "58 °C · 29 tok/s" when known.

### Sampling mechanism

One `SystemMonitor` in the server with two tiers. Nothing is spawned per sample.

| Tier | Runs | Sources | Cost |
|---|---|---|---|
| Always on | Every 5 s | One long-lived child: `nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits -l 5`, read line by line. Gate state is in memory. | One idle process, no spawns |
| On demand | Every 2 s, only while at least one client is subscribed to the system stream; stops 10 s after the last one leaves | `sysinfo`, WMI GPU counters, llama.cpp `/metrics` | About 31 ms of CPU per sample in the WMI host (measured), plus the `sysinfo` refresh |

- **The always-on tier** exists because section 3 needs the GPU temperature to decide the pause. The child is started with `kill_on_drop`; if it exits it is restarted with backoff (5 s, doubling to 5 min).
- **CPU and RAM:** `sysinfo`, one `System` kept alive, refreshing processes with CPU and memory only. Per-process CPU is divided by the logical core count so it reads like Task Manager (share of the whole CPU). The first sample after start has no CPU values; show "–".
- **Per-process GPU:** the same counters as `\GPU Engine(*)\Utilization Percentage` and `\GPU Process Memory(*)\Dedicated Usage`, read through WMI with the `wmi` crate (safe API, no spawn) on one dedicated thread:
  - `SELECT Name, UtilizationPercentage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine WHERE UtilizationPercentage > 0`
  - `SELECT Name, DedicatedUsage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory`
  - Instance names look like `pid_29372_luid_0x00000000_0x00013149_phys_0_eng_3_engtype_Copy`; parse `pid`, `luid` and `engtype`.
  - This laptop has two adapters. Use the discrete one: the `luid` with the largest summed dedicated usage. Ignore the other.
  - GPU % for a process is the highest per-engine-type sum (Task Manager's rule); for a group, the sum over its processes, capped at 100.
- **Why not the alternatives:** PDH in-process needs `unsafe`; a `Get-Counter` or `typeperf` call per sample costs about a second of CPU; a long-lived `typeperf` fixes its instance list at start and misses new processes.
- **Model speed:** the gate times Asterick's own generations (tokens from `usage` over elapsed time, and stream deltas per second while running). llama.cpp `/metrics` adds the job engine's traffic: `llamacpp:predicted_tokens_seconds`, `llamacpp:prompt_tokens_seconds`, `llamacpp:requests_processing` and `llamacpp:requests_deferred`. This needs `--metrics` added to `common` in `jobs/apps/api/src/local-llm.ts`. `/slots` is the fallback for "is it generating"; without either, only Asterick's own numbers show.

### Process groups

Processes are grouped by executable name and summed. Pinned rows, in this order, shown even at zero:

| Row | Match |
|---|---|
| Model (llama-server) | `llama-server.exe` |
| Chrome | `chrome.exe` |
| Asterick | the server's own pid |
| Job engine (node) | `node.exe` whose command line contains the `jobs` directory |
| Top 5 others | highest of CPU %, GPU % and RAM share; re-ranked every 10 s so rows do not jump |
| Everything else | the remainder, summed |

### API

- `GET /api/system/stream`: SSE, one `SystemSnapshot` every 2 s. Subscribing starts the on-demand tier.
- `GET /api/system`: the latest snapshot once. It serves the always-on fields at any time; process fields are null unless the stream is running.
- `/api/events` gains `{"type":"gate", …gate}` on every gate change, for the chat and the sync bar.

```json
{
  "at": "…",
  "sources": {
    "processes":   { "ok": true,  "reason": null },
    "gpu_per_app": { "ok": true,  "reason": null },
    "gpu_totals":  { "ok": true,  "reason": null },
    "model":       { "ok": false, "reason": "llama-server was started without --metrics" }
  },
  "cpu": { "percent": 23.1, "cores": 24 },
  "ram": { "used_mb": 21400, "total_mb": 32500 },
  "gpu": { "name": "RTX 5070 Ti Laptop GPU", "percent": 96, "vram_used_mb": 10850, "vram_total_mb": 12227,
           "temp_c": 81, "temp_warn_c": 93, "temp_limit_c": 98, "power_w": 92.4 },
  "model": { "state": "generating", "label": "Chat reply", "tok_s": 29.4, "prompt_tok_s": 612.0,
             "last_tok_s": 30.1, "other_clients_waiting": 0 },
  "gate": {
    "running": { "id": 41, "label": "Chat reply", "lane": "interactive", "since": "…" },
    "cooling_until": null,
    "waiting": [ { "id": 42, "label": "Learning review", "lane": "user", "since": "…" } ]
  },
  "apps": [
    { "key": "model", "name": "Model (llama-server)", "pinned": true, "processes": 1,
      "cpu_percent": 9.8, "ram_mb": 6120, "gpu_percent": 94.0, "vram_mb": 10410 }
  ],
  "rest": { "processes": 212, "cpu_percent": 3.2, "ram_mb": 9800, "gpu_percent": 1.0, "vram_mb": 190 }
}
```

`model.state` is `generating`, `reading` (prompt processing), `idle` or `stopped`. Any number that is unavailable is `null`, never 0.

### Layout

Top to bottom in the 720 px column:

1. **Gauges**, a row of four: GPU temperature, GPU use, VRAM, RAM.
   - Each is a stat number (mono 24/28) with its unit, a 4 px track with a fill, and a caption (13/18, `--text-2`).
   - The temperature gauge has tick marks at 93 and 98 and the caption "Model stops at 98 °C". Its fill is `--text-2` below 93, `--attention` from 93 and `--danger` from 98; a word goes with the colour: "Normal", "Hot", "At the limit".
   - VRAM and RAM read "10.6 of 11.9 GB".
2. **Model**, a ruled block:
   - Line 1: status dot and word, the label and the speed: "Generating · Chat reply · 29.4 tok/s", "Reading the prompt · 612 tok/s", "Idle · last reply 30.1 tok/s", or "Stopped".
   - Then the gate queue as rows: a pulsing info dot for the running entry with elapsed time; "Cooling · 9 s" when pausing; a hollow dot per waiting entry with its lane chip (Chat, You, Background) and wait time. Empty: "Nothing is waiting."
   - If `other_clients_waiting` is above zero: "The job engine has 1 request waiting at the model."
3. **Apps**, a `DataTable`, Compact density: App · CPU · RAM · GPU · VRAM.
   - Numbers are mono, right-aligned, one decimal for percentages, GB above 1024 MB. Each percentage cell has a 2 px bar underneath, `--text-3`, or `--info` for the highest value in the column.
   - Pinned rows first, a hairline, the top five others, then "Everything else".
   - Header caption: "Updated every 2 s while this page is open."
4. **Watchdog limits**, as in the spec: editable limits and the last trip.

**Motion:** numbers change without animation; gauge fills and cell bars ease over 180 ms; the only pulse is the running dot. **Loading:** gauge skeletons and six skeleton rows.

### Degradation

| Missing | What the screen does |
|---|---|
| WMI GPU counters | The GPU and VRAM columns show "–". One caption under the table: "Per-app GPU numbers are unavailable on this system. Totals come from nvidia-smi." Gauges still work. |
| `nvidia-smi` | The temperature, GPU use and VRAM gauges show "–" and "nvidia-smi did not answer". If the counters work, VRAM is the sum of the per-app values and is marked "from Windows counters". The pause rule in section 3 falls back to its fixed value. |
| `/metrics` | Speed shows Asterick's own generations only, with the caption "Job engine traffic is not counted. Start the model with --metrics." |
| Not Windows | CPU and RAM only. |
| Stream dropped | The last values dim to `--text-3` with "Updated 14 s ago · Reconnecting…". |

A failing source is retried every 60 s, not every sample.

## 3. Advice on speed

**Slow generation is fine. Slow starts are not.** 30 tok/s is about four times faster than reading speed, so once text is flowing nobody is waiting on the model. What the user feels is the dead time before the first word, and most of that is not the model.

| Where | Does speed matter? |
|---|---|
| Scheduled work: drafting, learning review, stats | No. Nobody is watching; a draft that lands five minutes later is the same draft. |
| Buttons the user pressed: Draft next, Learn now, Suggest replies | A little. They need honest progress, not speed. |
| Chat | Yes, but only time to first token and the gaps between tool steps. |

Where a chat reply's wait comes from today:

- The gate is first come, first served, so a chat message can wait behind a draft or a review, plus a 15 s pause.
- The 15 s pause is paid before every step, so a reply that uses three tools waits about 45–60 s doing nothing.
- Prompt processing at 400–750 tok/s means an 8,000-token conversation takes 11–20 s before the first word whenever another job has used the model's single slot in between.

### Recommendations, by value per effort

1. **No pause before interactive generations while the GPU is cool.** Apply the pause before `user` and `background` work only. Before `interactive` work, skip it when the GPU is under 85 °C, use 5 s from 85 to 92 °C, and the full 15 s from 93 °C or when the temperature is unknown.
   - Impact: about 15 s saved per step; a three-tool reply starts and finishes 45–60 s sooner.
   - Effort: small, inside `gate.rs`, using the always-on temperature.
   - Heat: a chat turn is a short burst and the watchdog still stops the model at 98 °C. Background work keeps its full pause, including after a chat reply.
2. **A priority lane in the gate.** Three lanes: `interactive` (chat), `user` (buttons the user pressed), `background` (scheduled). The next permit goes to the highest lane, oldest first. A running generation is never cancelled.
   - Impact: the worst wait before a chat reply starts drops from the whole backlog to one generation (typically 10–30 s, about 70 s at the 2,048-token cap); usually zero.
   - Effort: small to medium. `ChatRequest` gains `lane` and `label`; the semaphore becomes a small priority queue; the gate publishes its snapshot.
3. **Say what the wait is.** Replace the chat's bare "Thinking" with the gate's state, in the same 14/20 `--text-2` line, switching by cross-fade in 120 ms:
   - "Waiting for Drafting a story to finish · 0:08"
   - "Starting in 4 s · the GPU is cooling"
   - "Reading the conversation…" (prompt processing)
   - then the stream, with the existing Stop button throughout.
   - Tool steps already show as rows; add the elapsed time to a running one. After the reply, a mono meta line: "29 tok/s · 14 s".
   - Impact: no time saved, but a wait with a reason and a clock reads as work, not as a hang. Effort: small, and it reuses the gate events from recommendation 2.
4. **Background work stays out of the way while the user is chatting.** Background requests wait until 90 s after the last interactive generation ended.
   - Impact: follow-up messages do not land behind a draft, and the conversation stays in the model's single slot, saving the 11–20 s re-read.
   - Effort: small. Cost: scheduled work can be delayed for as long as a chat lasts; that is the trade this section argues for.
5. **Scale the background pause with temperature.** 15 s under 80 °C, 30 s from 80 to 89 °C, 60 s from 90 °C.
   - Impact: fewer watchdog stops, each of which costs a model restart and a failed job. Effort: small once recommendation 1 exists.
6. **Do not cancel background generations for chat.** Preemption throws away a half-made draft and the heat that went into it, to save about 20 s. Revisit only if the measured wait before a chat reply is often above 30 s after recommendations 1, 2 and 4.

Two limits to state openly:

- The job engine does not use this gate. A job run can still hold the model while a chat waits; the System view shows this as "The job engine has 1 request waiting at the model", and the chat shows "Waiting for the model…". Routing the job engine through the gate is a separate piece of work.
- The watchdog starts two processes every 3 s, one of them PowerShell. That is a steady background cost of exactly the kind the System view exists to show. It should read from one long-lived `nvidia-smi -l` and one long-lived `typeperf "\Memory\Committed Bytes" "\Memory\Commit Limit" -si 3` instead. Its cost was not measured here; the Apps table will show it once built.

## 4. Build list

1. **Gate lanes and snapshot** (`crates/core/src/model/gate.rs`, `ChatRequest`).
   - `ChatRequest` carries `lane` and `label`; every caller sets them (chat: interactive; Draft next, Suggest replies, manual learning: user; loops: background).
   - Check: a test queues background, user and interactive requests behind a running one and they start in the order interactive, user, background; the peak concurrency is still 1.
   - Check: the snapshot lists the running entry, the waiting entries in order and `cooling_until`, and `/api/events` emits a `gate` event on each change.
2. **Pause rules** (recommendations 1, 4 and 5).
   - Check, with a fake temperature source: interactive pause is 0 s at 70 °C, 5 s at 88 °C, 15 s at 95 °C and when unknown; background pause is 15, 30 and 60 s at 70, 85 and 92 °C.
   - Check: a background request made 10 s after an interactive reply starts no earlier than 90 s after that reply ended.
   - Check: a chat reply with three tool calls on a cool GPU shows no 15 s gaps between steps in the log.
3. **Learning sync backend** (migration 0013, `LearningSync`, the three endpoints).
   - Check: two concurrent `POST /api/learning/sync` calls produce one `learning_syncs` row; the second response has `already_running: true`.
   - Check: a POST while the loop's run is active starts nothing.
   - Check: with 4 new decisions the outcome is `waiting`, no model call is made, stats lessons are refreshed and `pending` is 4.
   - Check: settings survive a restart; turning auto off makes `next_run_at` null and no automatic run happens; an interval of 20 returns 422.
   - Check: a manual run moves `next_run_at` to one interval after it finished.
   - Check: while a draft is generating, a manual run reports `state: "queued"` and `behind: "Drafting a story"`, then `reviewing`.
4. **Learning sync UI** (`ui/src/x/Learned.tsx`, a shared `LearningSync` component, the palette action).
   - Check: every row of the state table renders with its dot, line and button; light and dark; keyboard reachable.
   - Check: the button cannot start a second run; the rules list refreshes when a run ends; a manual run toasts and an automatic one does not.
   - Check: `JobsLearned.tsx` is unchanged.
5. **System monitor backend** (`SystemMonitor`, `/api/system`, `/api/system/stream`).
   - First confirm the `wmi` crate builds under `unsafe_code = "forbid"` and returns both queries. If it does not, stop and report; do not fall back to a spawn per sample.
   - Check: with no stream subscriber, only the long-lived `nvidia-smi` child exists and no process is started over 5 minutes (compare process creation counts).
   - Check: with the System screen open, Asterick plus the WMI host average under 2% of total CPU over 5 minutes.
   - Check: per-app VRAM sums to within 10% of `nvidia-smi` `memory.used`; llama-server's GPU % tracks the total while generating.
   - Check: a process started after the stream began appears within 4 s.
   - Check: killing the `nvidia-smi` child brings it back; renaming it away yields `gpu_totals.ok: false` and nulls, not zeros.
6. **Settings shell and System section** (`ui/src/screens/Settings.tsx`, a `Gauge` component).
   - Check: `/settings#system` shows the gauges, the model block with the gate queue, and the Apps table with the four pinned rows, five others and the remainder.
   - Check: each row of the degradation table renders as described when its source is forced off.
   - Check: leaving the page closes the stream, and the on-demand tier stops within 10 s.
7. **Model speed** (`--metrics` in `jobs/apps/api/src/local-llm.ts`, the `/metrics` reader).
   - First confirm with `curl` which of `/metrics` and `/slots` this llama.cpp build serves.
   - Check: during a chat reply the model block shows a live tok/s within 15% of the reply's final `usage` rate; during a job-engine run it shows "generating" although the gate is empty.
8. **Chat waiting states** (`ui/src/chat/TurnView.tsx`).
   - Check: a message sent during a draft shows "Waiting for Drafting a story to finish" with a running clock, then "Reading the conversation…", then the stream; Stop works in every state.
   - Check: the finished reply shows its tok/s and duration.
9. **Watchdog polling** (optional; `jobs/apps/api/src/watchdog.ts`).
   - Check: the watchdog starts no process per tick, and still stops the model at 98 °C in a test with a faked reading.

Steps 1 and 2 come first: steps 3, 4 and 8 depend on the gate snapshot. Steps 5 to 7 are independent of the rest.
