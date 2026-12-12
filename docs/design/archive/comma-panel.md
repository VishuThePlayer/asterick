# Comma side panel: design spec

Comma is the way AI agents act in the user's own browser. The side panel answers three questions, in this order: **what needs me, who is using my browser right now, and what may they do on this site.** It is not a job tracker. A job run is one kind of caller and gets the same row as any other.

Scope: `comma/entrypoints/sidepanel/*` and new modules in `comma/lib/`. No engine (`jobs/`) change is required.

## 0. Decisions

1. **The composer goes.** No goal box, no Assisted/Supervised/Autonomous control, no "Apply to the job on this page", no "Use this tab". Work is started in Asterick; the panel observes and controls.
2. **One row type for every owner.** Runs and outside callers render through the same `CallerRow`, fed by a log the extension keeps. The panel stops streaming run events over SSE and stops folding text deltas.
3. **The extension records its own activity.** Today outside callers are invisible unless they click or type. Every tool call is now logged, redacted, in the background worker.
4. **The user gets a brake.** Pause one caller or pause everything, enforced in the extension, so it works for callers the engine knows nothing about.
5. **Refusals become requests.** When a caller is refused on a site, the panel shows a one-tap "Allow" card instead of leaving the agent to explain it in chat.
6. **Asterick's tokens replace the orange set.** `style.css` currently follows an older system (orange accent, 2 px radius, uppercase mono labels). It moves to the Asterick tokens in `ui/src/styles.css`: emerald accent, amber attention, blue info, 6/8/12 radius.
7. **Theme follows the OS**, with dark as the fallback.

## 1. Information architecture

One scrolling column, 320 to 480 px wide, 16 px side padding (12 px under 340 px). Sections top to bottom:

| # | Section | Shown when | Why here |
|---|---|---|---|
| 1 | Header | Always, sticky | Identity, connection, the brake |
| 2 | System strip | Something is wrong with Comma itself | Nothing below is true until this is fixed |
| 3 | Needs you | At least one item | The only section that costs the user if ignored |
| 4 | Active | Always (empty state when idle) | Who is in the browser right now |
| 5 | This site | Always | The permission the user changes most often |
| 6 | Recent | Any history | What happened while the user was away |
| 7 | Footer | Always | Exit to Asterick, version, tabs |

### Views by situation

- **Idle.** Header, Active empty state, This site, Recent. No strip, no Needs you heading.
- **One caller busy.** Its row in Active is expanded automatically: live step, last six steps, preview.
- **Several busy.** All rows collapsed to two lines each, most recently active first. The user opens one at a time (accordion). A row the user opened stays open; auto-expand never overrides the user's choice in that panel session.
- **Something needs the user.** Needs you appears directly under the header with an attention-soft background. On a new item the panel scrolls to top, the header shows a count badge, the toolbar icon shows the same count, and the document title becomes `(2) Comma`. The matching row in Active switches its status to "Needs you". Nothing else in the panel uses the attention colour.

An owner is **active** when it has a queued or running call, or its last call ended under 60 s ago, or it is an engine run in status `queued`, `running`, `waiting` or `awaiting_approval`. Otherwise it is in Recent. The 60 s linger stops rows jumping between sections between calls.

## 2. Foundations

### Tokens

Copy the token block from `ui/src/styles.css` (both themes) into `sidepanel/style.css`, apply the dark block by default and the light block under `@media (prefers-color-scheme: light)`. Delete the old `--accent:#ff5a1f` set and every rule that depends on `--r:2px`, `--fs-label` and uppercase tracking.

| Use | Token |
|---|---|
| Page | `--bg` |
| Raised row, input | `--surface` |
| Hairline | `--line` |
| Text, secondary, tertiary | `--text`, `--text-2`, `--text-3` |
| User's own action, success, connected | `--accent`, `--accent-soft` |
| Needs you, paused | `--attention`, `--attention-soft` |
| Working, live | `--info`, `--info-soft` |
| Failed, offline, refused | `--danger`, `--danger-soft` |

### Type

Geist and Geist Mono only (already bundled). No serif: the panel has no assistant prose.

| Role | Token | Used for |
|---|---|---|
| Meta | `--t-meta` 12/16 mono | Times, hosts, counts, durations, tool names |
| Caption | `--t-caption` 13/18 | Step rows, hints, secondary lines |
| UI | `--t-ui` 14/20 | Caller names, buttons, inputs |
| Body | `--t-body` 15/22 | The prompt in a Needs you card, nothing else |
| Section label | 12/16 Geist 500, `--text-3`, sentence case | "Needs you", "Active", "This site", "Recent" |

Numbers use `font-variant-numeric: tabular-nums`. No uppercase labels.

### Spacing, radius, motion

- Section gap 24. Section label to content 8. Row padding 10 × 12. Card padding 12 × 16.
- Radius: 6 chips, 8 rows, buttons and inputs, 12 Needs you cards and the preview image.
- Buttons: 28 px (`btn-sm`) inside rows, 32 px (`btn-md`) in cards. Reuse the `.btn`, `.icon-btn`, `.chip`, `.badge`, `.status-*`, `.field`, `.skeleton`, `.empty-state`, `.feed-row` rules from `ui/src/ui/ui.css` verbatim.
- Motion: 120 ms hover and press; 180 ms row expand (`grid-template-rows: 0fr → 1fr`) and card enter (opacity plus 4 px rise); 1.6 s pulse on live dots. Reduced motion: fades only, pulse off.
- Focus: 2 px accent outline, 2 px offset.

### Icons

Add `lucide-react`. Stroke 1.75, 16 px in rows, 14 px in meta. Delete the hand-written `ICONS` map.

| Thing | Icon |
|---|---|
| Asterick | `Asterisk` |
| Job run | `Briefcase` |
| Unknown caller | `Bot` |
| Job engine (internal calls) | `Server` |
| navigate, open_tab, focus_tab | `Globe` |
| read_page, get_page_text, read_article | `Eye` |
| find, web_search, linkedin_search | `Search` |
| x_read_timeline | `AtSign` |
| screenshot | `Camera` |
| click | `MousePointerClick` |
| type, form_input, fill_form | `Pencil` |
| select_option | `ChevronsUpDown` |
| key | `Keyboard` |
| upload_resume | `Paperclip` |
| scroll | `ArrowDownUp` |
| tabs_list, switch_tab | `PanelTop` |
| wait | `Clock` |

### Status

Dot or icon plus a word, from `ui/src/ui/Status.tsx`. The panel's words:

| State | Visual | Word |
|---|---|---|
| A call is running | Info dot, pulsing | Working |
| A call is queued (rate limit, or behind another) | Hollow dot | Waiting |
| Blocked on the user | Solid attention dot | Needs you |
| Paused by the user | Attention square | Paused |
| Active, between calls | Hollow dot | Idle |
| Run finished | Accent check | Done |
| Run or last call failed | Danger cross | Failed |
| Run stopped | Neutral square | Stopped |

## 3. Components

### 3.1 Header

44 px, sticky, `--bg`, hairline below.

- Left: the mark, then "Comma" (14/20, 600). The mark is the glyph `,` in Geist Mono 600 at 22 px, `--accent`, in a 16 × 20 box, raised 5 px so it sits on the text baseline like Asterick's `*`. `aria-hidden`.
- Right, in order: Needs you badge (`badge-attention`, hidden at zero, click scrolls to the section), connection chip, pause button.
- Connection chip (status dot plus word, caption size): "Connected" (accent dot), "Connecting…" (info, pulsing), "Offline" (danger), "Standing by" (attention). Tooltip gives the engine address `127.0.0.1:8787`.
- Pause button: `IconButton` 28 px, `Pause` icon, tooltip "Pause all agents". When paused it shows `Play`, tooltip "Resume agents", and the icon is `--attention`.

### 3.2 System strip

At most one, the first that applies. Full bleed, 12 × 16 padding, 2 px left rule in the tone colour, soft background, caption text, one 28 px button on the right.

| Condition | Tone | Copy | Button |
|---|---|---|---|
| Replaced by another browser | attention | "Another browser is connected. Agents are using that one; this browser is standing by." | Use this browser |
| Offline | danger | "Offline. The Asterick engine isn't running, so no agent can reach this browser." | Retry |
| Paused (all) | attention | "Paused. No agent can use this browser." | Resume |
| Extension lacks site permission | attention | "Comma can't read pages yet. Chrome needs your permission." | Allow on all sites |

Offline also has a `details` line under the copy: "How to start it" revealing `pnpm --filter @asterick/api dev` in mono with a copy button. "Retry" and "Use this browser" both send `BRIDGE_RECONNECT`; the button shows a spinner until the state changes or 5 s pass. "Connecting" is shown only in the header chip, never as a strip.

### 3.3 Needs you

Section label "Needs you" with the count. Cards stack, oldest first, 8 px apart. Card: radius 12, `--attention-soft` background, no border, enters with the 180 ms rise.

Card anatomy:
1. Head row: caller icon and name (caption, `--text-2`), age in mono on the right ("2m").
2. Prompt: body 15/22, `--text`. Markdown limited to bold, code, links, lists (keep the existing safe renderer).
3. Context line (caption, `--text-2`), optional.
4. Control, optional.
5. Actions: primary on the right, secondary to its left, both 32 px.

| Kind | Source | Prompt | Context line | Actions |
|---|---|---|---|---|
| Approval | Engine | The agent's own text | "On {host}" | **Approve** · Deny |
| Question | Engine | The lead text, or "Choose one" | none | Choice rows, then a text field "Or type an answer" · **Send** · Skip |
| Secure input | Engine | The agent's own text | "Stored encrypted on this computer. Never sent to the AI." | `SecureInput` · **Send** · Cancel |
| Your turn | Engine | The agent's own text | "Do it in the tab, then come back." | **I've done it** · Show tab |
| Site access | Extension | "{Caller} wants to click and type on {host}" | "It can already read this page. Asked {n} times." | **Allow for 1 hour** · Always · Not now |
| Submit | Extension | "{Caller} wants to press "{label}" on {host}" | "This sends something and can't be undone." | **Allow once** · Deny · Show tab |
| Protected field | Extension | "{Caller} reached a password or card field on {host}" | "Agents never fill these. Fill it yourself." | **Show tab** · Dismiss |
| New caller | Extension | "New caller: {name}" | "It can read pages. It can't click or type until you allow a site." | **OK** · Pause it |

Rules:
- **Approve needs a second press** when the engine approval is a submit (the prompt or `action` contains submit, send, apply, post or pay): the actions swap in place to "This can't be undone." · Cancel · **Submit**. Focus lands on Cancel; Enter does not submit; the swap reverts after 8 s.
- Choice rows: 44 px min, number in mono `--text-3`, title 14/20 500, optional second line caption. Click answers immediately. Keys 1 to 9 answer while the card has focus.
- Secure input clears and locks after sending; the card reads "Sent" for 1 s, then leaves.
- While an answer is in flight the card dims to 60% and its buttons are disabled. On failure the card stays, with a danger caption "Couldn't send. Try again."
- "Show tab" focuses the owner's current tab (`reopen(key, { focus: true })`).
- "Not now" hides a site request for that caller and host for one hour.
- Loading: none; the section is absent until the first item arrives. Offline: engine items disappear (they cannot be answered); extension items stay.

OS notification: one per new item, title "Comma needs you", body = caller name plus the prompt's first 100 characters. Sent by the background worker, only when no side panel is open.

### 3.4 Active

Section label "Active" with a count when above one. One `CallerRow` per active owner, 4 px apart, sorted: Needs you, Working, Waiting, Idle, Paused; then by last activity.

**Empty state** (idle): centred, 32 px top and bottom, no icon.
- Connected: "Nothing is using your browser." Caption: "Agents that connect show up here."
- Offline or standing by: "No agent can reach this browser." No caption.
- Paused: "Paused." Caption: "Calls are turned away until you resume."

**Loading:** two skeleton rows (52 px) until the first storage read returns; this is under 100 ms, so no spinner.

#### CallerRow, collapsed

Radius 8, `--surface` on hover, 10 × 12 padding, two lines, the whole row is the disclosure button.

- Line 1: caller icon (16, `--text-2`) · name (14/20, 500, one line, ellipsis) · optional chip ("Background", "Job run", "New") · status dot and word pushed right.
- Line 2 (mono 12/16, `--text-2`, one line, ellipsis): the live line.

| State | Live line |
|---|---|
| Working | "{verb} {target}" then " · {elapsed}" once over 3 s. Example: "Reading x.com/home · 12s" |
| Waiting on the X limit | "X read in {n}s" counting down |
| Waiting behind its own call | "Queued · {n} waiting" |
| Needs you | The first 60 characters of the Needs you prompt |
| Idle | "{last verb} {target} · {age}" |
| Paused | "Paused {age} ago · {n} calls turned away" |
| Failed | The first error line, in `--danger` |

#### CallerRow, expanded

Opens in 180 ms below the two lines, inside the same row surface.

1. **Actions row** (28 px buttons): Show tab (secondary) · Pause or Resume (ghost; for an engine run this is **Stop**, ghost, and it calls `POST /v1/runs/:id/stop`) · overflow menu: "Forget its tabs", "Clear its history".
2. **Preview.** 16:10, radius 12, hairline, `--surface` while loading. Loaded once on expand; refreshed every 3 s only while the caller is Working and the panel is visible. Caption under it in mono: "{host} · {age}". States: skeleton "Capturing…"; no tab: "No tab open."; capture unavailable: "No preview while the tab is in the background." with a text button "Show tab". Click opens the tab.
3. **Steps.** The last six entries of that owner's log, oldest at the top, with "Show {n} earlier" above (loads 20 more per click).
4. **Totals line** (mono 12/16, `--text-3`): "{calls} calls · {chars} characters returned (about {tokens} tokens) · since {time}".
5. **Run result** (engine runs only, when finished): hairline above, then the result text in caption size through the markdown renderer.

A paused caller's rows dim to 60% except the Resume button.

#### StepRow

28 px, caption size. Tool icon (14, `--text-3`) · phrase (`--text-2`, ellipsis) · right: duration in mono, or a spinner while running, or a danger cross.

Phrases come from the recorded `verb` and `target` (table in 4.1), so they never contain typed values.

- Failed: phrase stays, and the first error line follows on its own line in `--danger`, caption size.
- Refused: attention dot; second line says why in plain words: "Not allowed on this site", "Protected field", "Needs your approval", "Paused", "X read queue full".
- Expanded (click): a `--surface-2` block, radius 8, 8 × 10 padding, mono 12/16: tool name, the recorded detail, the outcome line, and "{chars} characters returned". Read tools add a "What it received" disclosure (see section 5).

`upload_resume` is an ordinary step: "Attached a file" with the file name as the outcome. No job-specific layout.

### 3.5 This site

Section label "This site". Reads the active tab of the focused window; updates on `tabs.onActivated` and `tabs.onUpdated`, no polling.

- Line 1: host (14/20, 500).
- Line 2: two facts as chips: "Read: any agent" (`chip-neutral`) and one of "Click and type: off" (`chip-outline`), "Click and type: {n} min left" (`chip-accent-soft`), "Click and type: always" (`chip-accent-soft`).
- Actions (28 px): off → **Allow for 1 hour** (secondary) · Always (ghost). Timed → Add 1 hour (secondary) · Always (ghost) · Remove (ghost). Always → Remove (ghost).
- Caption (`--text-3`): "Applies to Asterick and other outside agents. Password and card fields stay off limits. Job runs you start work on the sites they are sent to and ask before submitting."
- Not an https page: host line reads "This page", one chip "Click and type: not available", no buttons, caption "Only https pages can be allowed."
- "Always" asks once, inline: "Let agents click and type on {host} until you remove it?" · Cancel · **Allow always**.
- Under ten minutes left, the chip turns `chip-attention`.

Below: disclosure "Allowed sites ({n})". Rows 36 px: host · time left in mono ("always", "42 min") · Remove. Empty: "No sites allowed."

### 3.6 Recent

Section label "Recent" with a ghost text button "Clear" on the right (confirms inline: "Clear all history?" · Cancel · **Clear**).

One collapsed `CallerRow` per inactive owner, newest first, eight shown, then "Show all". Line 2 reads "{calls} calls · {last host} · {age}". Expanding shows steps and totals; no preview, and the only action is "Show tab" when one of its tabs is still open ("Reopen tab" when closed). Finished runs show their status word and result.

Empty: the section is absent.

### 3.7 Footer

Hairline above, 12 px top padding, caption size, `--text-3`.

- Left: "Open Asterick" text button with `ExternalLink` (opens `http://127.0.0.1:8790`).
- Right: version in mono ("0.3.0").
- Above both: disclosure "Tabs ({n})", the existing agent-tab list regrouped under caller names. Row 36 px: title (ellipsis), "closed" in `--text-3` when closed, Go or Reopen, and an icon button "Forget tab".

The "Bridge activity" log is removed; the activity log replaces it.

## 4. New data

All new keys use the `comma` prefix. The keys that carried the old product name (agent tabs, allowed sites, the bridge state) became `commaAgentTabs`, `commaAllowedSites` and `commaBridge` in 0.5.0, and `lib/migrate.ts` moves the stored values on start so nothing is lost. Every module below serialises its writes through one promise chain, as `agent-tabs.ts` does.

### 4.1 `lib/activity.ts`: per-owner activity log

```ts
export type Refusal = 'site' | 'protected' | 'submit' | 'paused' | 'rate';

export type ActivityEntry = {
  id: string;              // BridgeRequest.id
  owner: string;           // ownerOf(runId)
  tool: string;
  verb: string;            // "Reading", "Clicked" — from the table below
  target: string;          // host + path, a query, or a quoted label; max 80 chars
  host: string;            // '' when unknown
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  waitUntil?: number;      // set while a call waits on a rate limit
  ok?: boolean;
  refused?: Refusal;
  outcome?: string;        // one line, max 160 chars, redacted
  chars?: number;          // length of the text returned to the agent
  hasImage?: boolean;
};
```

**Where it is recorded.** In `executeTool` in `lib/tools.ts`, around the existing queue:
1. On arrival: `begin(request)` writes the entry to the live set.
2. When its turn starts inside `oneAtATime`: `start(id)`.
3. `xReadTurn` calls `waiting(id, until)` when a read has to wait.
4. On the response: `finish(id, response, refused?)` moves the entry from the live set to history and adds to the owner's totals.

`gateAndRun` passes the refusal reason to `finish` directly. For refusals raised inside `runTool`, `finish` classifies by text: starts with "Refused:" and contains "submits/sends" or "would submit" → `submit`; "Too many X reads" → `rate`. The `BridgeResponse` sent to the engine is unchanged.

**Host.** From a `url` argument when the tool has one; otherwise the URL of the owner's current tab read from the tab registry (never `ensureTab`, which would create a tab). `web_search` → `duckduckgo.com`; `linkedin_search` → `linkedin.com`.

**Storage.**
- Live: `storage.session` key `commaNow`, `Record<owner, ActivityEntry[]>` (running first, then queued). Cleared when the service worker starts, since no call survives a restart.
- History: `storage.local` key `commaActivity`, newest first. Keep 400 entries and 7 days, whichever is smaller; never more than 60 per owner.
- The panel subscribes with `storage.onChanged`; it does not poll.
- The old action log and `readActionLog`/`logAction` are removed once the panel reads `commaActivity`; `lib/migrate.ts` deletes the old log key.

**Verb, target and redaction.** `summarise(tool, args)` is the only place args are read, and it reads only the keys named here.

| Tool | Verb (running / done) | Target | Outcome kept |
|---|---|---|---|
| navigate, open_tab | Opening / Opened | host + path of `url`; "back", "forward" | New page title |
| read_page, get_page_text | Reading / Read | host + path of the current tab | none |
| read_article | Reading article / Read article | host + path | Article title |
| find | Looking for / Looked for | `query`, quoted, 60 chars | none |
| screenshot | Capturing / Captured | host | none |
| web_search | Searching / Searched | `query`, quoted, 60 chars | "{n} results" |
| linkedin_search | Searching LinkedIn / Searched LinkedIn | `keywords`, quoted | "{n} jobs" |
| x_read_timeline | Reading X / Read X | path of `url`, or "current page" | "{n} posts" |
| click | Clicking / Clicked | the element's label when the result names it, else `ref` | First line |
| type, form_input | Typing / Typed | "{n} characters" | none |
| fill_form | Filling / Filled | "{n} fields" | none |
| select_option | Choosing / Chose | `ref` | none |
| key | Pressing / Pressed | the key name if it matches `^(ctrl\|alt\|shift\|meta\|cmd\|\+\|enter\|tab\|escape\|backspace\|delete\|arrow\w+\|page\w+\|home\|end\|f\d+\|[a-z])+$` (case-insensitive), else "keys" | none |
| upload_resume | Attaching / Attached | "a file" | File name |
| tabs_list, switch_tab, scroll, wait, focus_tab | Listing tabs / Switching tab / Scrolling / Waiting / Showing tab | none | none |

Rules that apply to every entry:
1. **No typed values, ever.** `value`, `text`, `fields`, `values` and any arg flagged `secret` are counted, never stored.
2. **URLs lose their query string and fragment** before storage. Paths are cut at 60 characters.
3. **No page content.** Results of read tools are stored only as `chars` (section 5 covers the one temporary exception).
4. **Outcomes of value-bearing tools** (type, form_input, fill_form, select_option, key) are dropped on success. On failure the first line is kept after every string argument of three or more characters is replaced with "•••".
5. A failed call keeps the first line of its error, 160 characters.

Add vitest cases for rules 1, 2 and 4.

### 4.2 `lib/callers.ts`: who an owner is

```ts
export type CallerKind = 'caller' | 'run' | 'internal';
export type CallerRecord = {
  owner: string; kind: CallerKind;
  title: string;           // last runTitle seen, for runs
  firstSeen: number; lastSeen: number;
  calls: number; chars: number; turnedAway: number;
  acknowledged: boolean;   // false until the user dismisses the "New caller" card
};
```

Stored in `storage.local` key `commaCallers`, `Record<owner, CallerRecord>`, updated by `activity.finish`. Keep 40; drop runs not seen for 7 days.

Display, resolved in the panel only (nothing here is sent to agents):

| Owner | Name | Chip | Icon |
|---|---|---|---|
| `caller:asterick` | Asterick | none | `Asterisk` |
| `caller:asterick-auto` | Asterick | Background | `Asterisk` |
| `caller:<x>-auto` | name of `<x>` | Background | `Bot` |
| `caller:guest` | Unnamed caller | none | `Bot` |
| `caller:<other>` | `<other>` with hyphens as spaces, first letter capitalised | "New" until acknowledged | `Bot` |
| a run id | `runTitle` with a leading "Apply:" removed; "Job run" if empty | Job run | `Briefcase` |
| `default` | Job engine | none | `Server` |

`caller:asterick` and `caller:asterick-auto` are acknowledged from the start. Any other `caller:` name raises one "New caller" card the first time it is seen.

### 4.3 `lib/control.ts`: pause

```ts
export type Control = { pausedAll: boolean; paused: Record<string, number> }; // owner -> since (ms)
```

`storage.local` key `commaControl`. Checked at the top of `executeTool`, before queueing. A paused call returns `ok: false`, text: `Paused by the user in the Comma panel. Stop and tell the user; do not retry.` and is logged with `refused: 'paused'`. Exempt: `reload_extension` and passive screenshots. Pausing does not close tabs. Only the panel writes this key.

### 4.4 `lib/requests.ts`: what the extension needs from the user

```ts
export type CommaRequest = {
  id: string;
  kind: 'site' | 'submit' | 'protected' | 'new-caller';
  owner: string; host: string;
  label?: string;          // submit: the button's text
  at: number; count: number;
  snoozedUntil?: number;
};
```

`storage.local` key `commaRequests`. One per `kind + owner + host`; a repeat raises `count` and `at`.

- **site**: created where `gateAndRun` refuses on `canActOn`. Closed when the host is allowed, on "Not now" (snoozed one hour), or after 30 minutes without a repeat.
- **protected**: created where `gateAndRun` refuses on `pageSensitiveField`. Closed on Dismiss or after 30 minutes.
- **new-caller**: created by `callers.ts` on first sight. Closed by OK or "Pause it".
- **submit**: see below.

**Submit approval for outside callers.** The extension refuses a submit-like click unless `intent` is `"submit"`, on the assumption that the engine has already asked the user. For agent runs it has. `/v1/comma/call` forwards args untouched, so an outside caller can send `intent: "submit"` itself. Close this in `gateAndRun`: when the caller is `caller:*`, the tool is `click`, and `pageSubmitLike` says the target submits, create a `submit` request and wait up to 40 s for the user (the engine's own timeout is 45 s). Allow once → run the click. Deny or timeout → `Refused: the user has not approved pressing "{label}". Ask them to approve it in the Comma panel, then try once more.` An approval given after the timeout is kept for two minutes and spends itself on the next matching click (same owner, host and label). The same rule covers `key` with Enter where `pageEnterSubmits` is true.

**Badge and notifications.** The background worker sets `chrome.action.setBadgeText` to the number of open requests plus engine interactions (it fetches `/v1/interactions` when a tool call arrives, at most every 5 s, and on its one-minute alarm), badge colour `#f59e0b`. It raises the OS notification for new items when no panel is open.

### 4.5 `lib/bridge-state.ts`: connection

`BridgeState` gains `'replaced'`, and the stored value gains `since: number`. `bridge-client.ts` publishes `replaced` on close code 4001. `ensureBridge` clears the pending `retryTimer` before reconnecting, so "Use this browser" takes effect at once instead of after the five-minute back-off. The `activity: string[]` field is dropped.

### 4.6 Engine data the panel still reads

- `GET /v1/interactions` every 1.5 s while connected (unchanged).
- `GET /v1/runs` every 5 s while connected, for status, title and result of runs that appear as owners. No `/events` stream.
- `POST /v1/runs/:id/stop`, `POST /v1/runs/:id/interactions/:iid` (unchanged).

When the bridge is not connected the panel makes no engine requests; the strip explains why.

## 5. Token efficiency

The rule: **the panel reads the extension's own records; nothing is added to a tool result for the panel's sake.** The `BridgeResponse` an agent receives does not grow by one character under this spec.

1. **Preview instead of screenshots.** The panel asks the background worker for a passive capture (`runtime.sendMessage({ type: 'COMMA_PEEK', owner })`, served by the existing passive screenshot path, returned to the panel and never stored). The user sees the page; the agent is not asked to screenshot it and no image enters any context.
2. **"What it received".** For read tools (`read_page`, `get_page_text`, `read_article`, `find`, `web_search`, `x_read_timeline`) the worker keeps the last result per owner in `storage.session` key `commaSeen`: `Record<owner, { id, tool, at, text, chars }>`, `text` cut at 12,000 characters, replaced on the next read, removed on pause, "Clear its history" and browser close. The step's detail block shows it in a 200 px scrolling mono box, headed "What it received · {chars} characters". A `read_page` that returned only changes is labelled "Changes since its last read". This is the same text the agent got, so the user checks the real thing at zero token cost.
3. **A meter per call and per caller.** Every step shows the characters returned; every caller shows its total and an estimate ("about {chars ÷ 4} tokens", always worded "about"). A step that returned more than 20,000 characters gets a `chip-attention` "Large". This is how the user, and the people building callers, find the reads worth replacing with `read_article` or a narrower `find`.
4. **Short refusals.** Refusal texts stay one sentence that tells the agent to stop. The explanation, the button and the retry live in the panel, not in the agent's context.
5. **Names stay in the panel.** Display names, icons and chips are derived from the owner id. Callers send nothing extra and receive nothing extra.

## 6. Accessibility

- Needs you is an `aria-live="polite"` region; a new card is announced with caller and prompt.
- Every row is reachable with Tab; Enter or Space toggles; Escape collapses the open row.
- Icon-only buttons have a tooltip and `aria-label`.
- Colour is never the only signal: every state has a shape and a word.
- Text contrast meets 4.5:1 in both themes; check `--text-3` on `--attention-soft`.
- Hit targets are at least 28 px tall, 44 px for choice rows.

## 7. Build order

1. **Tokens and primitives.** Replace `style.css` tokens with Asterick's; port `.btn`, `.icon-btn`, `.chip`, `.badge`, `.status-*`, `.field`, `.skeleton`, `.empty-state`; add `lucide-react`; build the header with the comma mark.
   *Check:* no `#ff5a1f`, no uppercase labels, no 2 px radius left; header renders in light and dark at 320 and 480 px; focus ring visible on every control.
2. **Connection.** `replaced` state, `since`, `retryTimer` fix, system strip.
   *Check:* stop the engine → "Offline" strip within 2 s and Retry reconnects after restart; connect a second browser → first shows "Another browser is connected" and "Use this browser" reconnects in under 2 s.
3. **Activity log.** `lib/activity.ts`, the `summarise` table, hooks in `executeTool` and `xReadTurn`, vitest for redaction.
   *Check:* after `type` with value `hunter2secret`, that string appears nowhere in `storage.local` or `storage.session`; a navigate to `https://a.com/p?token=abc` is stored as `a.com/p`; two X reads in a row leave the second with a `waitUntil` about 30 s out; history never exceeds 400 entries.
4. **Callers and Active.** `lib/callers.ts`, `CallerRow`, `StepRow`, empty state, the 60 s linger, Recent, removal of the composer, SSE code, "Bridge activity" and the old action log.
   *Check:* calls from `asterick`, `asterick-auto` and an agent run at the same time show three rows with correct names, chips and live lines; with one caller the row opens by itself; the live line updates within 300 ms of a call starting, without polling; a finished run shows its result under Recent.
5. **Pause.** `lib/control.ts`, per-caller Pause, header pause, strip.
   *Check:* with one caller paused its next call returns the paused text in under 50 ms while another caller keeps working; "Pause all" turns away every call except `reload_extension`; state survives a browser restart.
6. **Needs you.** Engine cards restyled; `lib/requests.ts` with site, protected, new-caller and submit; badge, title count, notifications.
   *Check:* a refused click from `asterick` on an unlisted site produces one card (a second refusal raises the count, not the card count); "Allow for 1 hour" removes the card and the retried click succeeds; a caller sending `click` with `intent: "submit"` on an allowed site is held until "Allow once" and refused on Deny or after 40 s; the toolbar badge matches the header badge with the panel closed.
7. **This site.** Event-driven host, chips, Allow / Add 1 hour / Always / Remove, allowed-sites list.
   *Check:* switching tabs updates the host within 200 ms; a site with eight minutes left shows the attention chip; a non-https page shows no buttons.
8. **Preview and "What it received".** `COMMA_PEEK`, `commaSeen`, totals line, "Large" chip.
   *Check:* the preview refreshes only while the row is open, the caller is Working and the panel is visible; `commaSeen` holds at most one entry per owner and is empty after a browser restart; the size of a `BridgeResponse` for a fixed page is byte-identical before and after this work.
9. **Pass.** Keyboard walk, reduced motion, 320 px layout, contrast.
   *Check:* every action is reachable without a mouse; nothing scrolls sideways at 320 px; with reduced motion on, nothing pulses or slides.
