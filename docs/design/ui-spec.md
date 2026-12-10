# UI design spec (Fable)

## 1. Direction
**An operations console with a quiet reading surface.** Claude's UI is a page for reading one answer; this app is a workbench where things run, wait on the user and get decided. It is denser, status-rich and keyboard-first.

What makes it distinct:
- ruled rows and mono tabular numbers in place of cards everywhere;
- one status language (dot + word) across workspaces;
- emerald reserved for the user's own action and for success;
- a single "Needs you" inbox across workspaces.

Serif only for assistant prose.

The current screens are too small and narrow: a 720 px column of 13 px text on a wide monitor. Use a three-zone layout with a context panel.

References:
- Linear: density, keyboard, palette, restraint.
- Superhuman: one-at-a-time triage, shortcut hints, undo.
- Vercel: run and log views, status dots, Geist.
- Stripe: tables, filters, detail drawers, settings forms.

## 2. Design system
### Colour
Keep the existing neutral tokens; add semantic ones. In dark, raise text-2 and text-3 to 0.64 and 0.46 white.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--accent` | `#047857` | `#34d399` | Primary action, success, high score |
| `--attention` | `#b45309` | `#f59e0b` | Needs you |
| `--info` | `#1d4ed8` | `#7aa2f7` | Running, live |
| `--danger` | `#b91c1c` | `#f87171` | Failed, destructive, over limit |

Each has a `-soft` variant at 12–14% alpha.

### Type
Geist for UI; Source Serif 4 for assistant prose and the greeting; Geist Mono for numbers, meta and code. Weights 400, 500 and 600 only.

| Role | Size / line |
|---|---|
| Meta (mono) | 12/16 |
| Caption | 13/18 |
| UI, sidebar, tables | 14/20 |
| Body and post text | 15/22 |
| Assistant serif | 16/26 |
| Section title (600) | 18/24 |
| Page title (600) | 22/28 |
| Stat number (mono) | 24/28 |
| Greeting (serif) | 28/34 |

### Spacing, radius, elevation, motion
- **Spacing:** 4, 8, 12, 16, 24, 32, 48.
- **Radius:** 6 for chips and small inputs, 8 for buttons and rows, 12 for cards and popovers, 16 for dialogs and sheets, 22 for the composer, full for dots and pills.
- **Elevation:** page; surface with a hairline; popover with a shadow; dialog with a shadow and a 40% scrim. No card shadows.
- **Motion:** 120 ms for hover and press, 180 ms for expand and panel, 240 ms for dialogs and sheets; springs only on swipe cards; a 1.6 s live pulse. Reduced motion replaces movement with fades and stops the pulse.

### Icons
- lucide only, stroke 1.75; 16 px in rows and buttons, 14 px in meta.
- `--text-2` at rest, `--text` on hover.
- Never filled; no emoji.
- Every icon-only button has a tooltip and an `aria-label`.
- Workspace icons: message bubble for Chat, at-sign for X Manager, briefcase for Job Manager.

### Density
Tables only. Comfortable (44 px rows, the default) or Compact (36 px), toggled in the table toolbar and remembered.

### Status
Always a dot or icon plus a word; never colour alone.

| State | Visual |
|---|---|
| Queued | Hollow neutral dot |
| Running / live | Info dot, pulsing |
| Needs you | Solid attention dot on an attention-soft row |
| Done, applied, posted | Accent check |
| Failed | Danger cross plus the first error line |
| Stopped, skipped, stale | Neutral square or `--text-3` |

### Scores
- Mono, in three tones: high in accent (jobs 75+, drafts 8+), middle in `--text`, low in `--text-3`. Never red.
- Job verdict chips: Apply, Stretch, Skip.

### Job status chips
| Status | Chip |
|---|---|
| New | Outline |
| Saved | Neutral |
| Applying | Info |
| Applied | Accent-soft |
| Interview, Offer | Solid accent |
| Rejected, Skipped | `--text-3` |

## 3. Shell
**Zones:** sidebar 264 px | main | context panel 440 px.

| Width | Behaviour |
|---|---|
| 1280 and up | All three zones; the panel docks when something is selected |
| 1024–1279 | Sidebar and main; the panel is a 480 px drawer |
| 640–1023 | Sidebar off-canvas; the panel is a full-width drawer |
| Under 640 | Phone mode |

Streams and chat keep a 720 px reading column; tables use up to 1120 px.

**Sidebar, top to bottom:**
1. App name and collapse button.
2. New chat.
3. Search, with the Ctrl+K hint.
4. **Needs you**, with an attention count; hidden at zero.
5. Workspaces: X Manager and Job Manager, pinned. Each has one badge: attention-coloured if something needs the user, otherwise a neutral waiting count.
6. Recents.
7. Footer: four status dots (Model, Bridge, Job engine, Phone), each linking to its Settings section, then Settings and theme.

**Inbox (`/inbox`):**
- Everything blocked on the user across workspaces: submit approvals, agent questions, credential, OTP and CAPTCHA handoffs, and failed runs to acknowledge.
- X drafts are not in it.
- Row: workspace icon, title, what is needed, age, and one primary action that opens the item in the context panel.
- The count also goes in the document title.

**Command palette (Ctrl+K):**
- Groups: Needs you; Go to (every tab); Actions (Draft next story, Find jobs, Start or stop model, Pair phone); Recent chats; Jobs matching.
- Shortcuts right-aligned. `?` opens a shortcut sheet; `G` then `X`, `J` or `I` jumps to a workspace or the inbox.

**Toasts and notifications:**
- Toasts sit bottom-centre of main, one at a time, for 5 s, with an optional action. Errors persist until dismissed.
- OS notifications only for needs-you items and finished runs while the window is unfocused; toggled in Settings.

**Settings:**
- A sticky section list (200 px) on the left and a 720 px form column.
- Each section has a title and a one-line description; rows put the label left and the control right.
- A sticky "Unsaved changes · Discard · Save" bar appears on change.

| Section | Contents |
|---|---|
| General | Theme, density, notifications |
| Models | Groq key status, local endpoint and preset, context, thinking, per-role routing, Start/Stop with live state |
| Bridge and extension | Connection, version, browser, pairing token (regenerate), test-pages-only switch |
| Watchdog | Live gauges for RAM, VRAM, GPU temperature and power with warn and danger marks; editable limits; last trip |
| X | Handle, cadence, sources |
| Jobs | Supervised mode (fixed), parallel runs, search providers, alert mailbox |
| Saved logins | Hosts with saved date and Remove; values never shown |
| Phone access | See section 6 |
| Data | Training export, backup |

## 4. Job Manager
- **Header:** title; tabs Stream, Queue (count), Jobs, Tracker, Runs (live count), Profile, Learned; primary button "Find jobs".
- **Sticky strip (44 px):** new today · waiting on you · applied this week · runs live.

### Stream
Date separators, the shared feed-row anatomy, chat turns interleaved.
- **Job batch:** "6 new matches · best 82"; expands to the list.
- **Run:** dot, role at company, current step ("Filling page 2 of 3"), elapsed time; opens the live view in the panel.
- **Needs you:** attention-soft row with one inline action.
- **Applied:** accent check, role, company.
- **Learned:** as in X Manager.

### Queue
A segmented control with Approvals first when non-empty, then Jobs to decide.

**Job card:**
- **Compact:** role; company · location · work mode · posted age; fit score and verdict chip; two reasons for and one against; source chip.
- **Expanded (focused):** description excerpt, matched skills, pay if known, "Open posting", and Apply (the only accent button in view), Save, Skip.
- **Controls:** → or swipe right queues the application, with a 5 s Undo toast. ← or swipe left skips, with reason chips (location, seniority, stack, company, pay, stale). `S` saves, `O` opens the posting, ↑↓ move.

**Approval card (never swipeable):**
- **Top:** role, company, site, warnings. A generated answer not yet checked counts as a warning.
- **Left:** the run's tab screenshot at 16:10, with capture age, Refresh, click to zoom, and "Show tab in browser".
- **Right:** a table of Question, Answer and Source (profile, saved, or generated, with an attention mark on generated). Each row has Edit, which sends the correction to the run; the run refills and returns for approval.
- **Footer:** Decline (secondary, left) and "Submit application" (accent, right).
- **Confirm dialog:** "Submit to <company> for <role>? This sends the application and cannot be undone." Default focus is on Cancel, and Enter does not submit.

### Handoffs
A dialog on desktop and a bottom sheet on phone, also listed in the inbox. The stream shows only a row such as "Workday needs a one-time code" with an "Enter code" button.
- **Credentials:** host shown; username and password, masked, no reveal by default; a "Save to this computer's vault" checkbox.
- **OTP:** six boxes with `autocomplete="one-time-code"`.
- **CAPTCHA:** "Solve it in the browser tab", with "Show tab" and "I've solved it".
- **All three** carry "Sent only to the form in your browser. Never stored in chat or shown to the model."; after sending, the fields clear and the row reads "Sent".

### Jobs
- **Toolbar:** query, location, posted-within, max years, providers popover, Find. Below it: status filter tabs with counts, a hide-skipped toggle, the density toggle.
- **Columns:** checkbox; Role (title, then company · location on a second line); Posted; Fit; Status (chip with menu); actions (Apply, more).
- **Row click** opens detail in the context panel: description, fit breakdown, past runs, links.
- **Selecting rows** shows a bulk bar: Apply, Skip, Remove (confirm).
- **While searching,** a progress row shows boards scanned.

### Tracker
- A list grouped by stage: Saved, Applying, Applied, Interview, Offer, and Closed (collapsed).
- Row: role, company, last activity, next-step note.
- Stage changes through the chip menu or keys 1–6.

### Runs
- **List:** live, then queued, then history by day.
- **Selected run:** header with role, state, elapsed, Stop, "Show tab"; the screenshot refreshes about once a second while live, with a "Live" pill.
- **Step log:** icon, verb phrase, target, state and duration per row; details collapsed, errors expanded; "Show N earlier steps".
- A pending approval or handoff is pinned above the screenshot.

### Profile
One scroll with an anchor list:
- **Resume:** file card with Replace and View.
- **Details:** form.
- **Saved answers:** table with use count. Proposed updates appear as attention rows with Accept and Dismiss.
- **Experience.**
- **Memory:** mono editor.

### Learned
Same component as X Manager: Preferences, Lessons, and Noticed ("2 of 3"), each expandable to its evidence.

## 5. X Manager refinements
- Adopt the type scale; text is currently one step too small.
- Use the context panel: selecting a story or post opens its drafts or view curve there, and the stream stays a list.
- Replace the oversized solid-green header button with the standard 32 px primary button.
- Give tabs counts.
- Use the shared strip, feed row, status and score components. Performance uses the shared table with density.
- Draft scores use the three-tone rule; format chips use the neutral chip.
- Keep the story-group stream and the one-story queue.

## 6. Phone (tunnel)
**Gets:** Inbox, Queue, Runs, and the workspace chats.
**Does not get:** Settings, saved logins, the vault, model control, profile editing.

**Layout under 640 px:**
- A 56 px bottom tab bar (Inbox, Queue, Runs, Chat) above the safe area.
- A single column of full-width cards with 16 px padding; touch targets 44 px or larger.
- Details open as sheets; actions are always visible, since there is no hover.
- Job and draft cards swipe as on desktop. Approval Submit is a button plus a confirm sheet.
- Quick tunnels buffer streams, so run views poll about once a second and show "Updated 2 s ago".
- OTP entry works from the phone; a CAPTCHA shows the screenshot and "Needs your laptop".
- If the laptop is unreachable, a full-screen state with Retry.

**Pairing:**
1. Laptop: Settings → Phone access → Start. It shows a QR code, the link, an 8-character code and its expiry.
2. Phone: "Enter the code shown on your laptop", with eight uppercase boxes.
3. Errors are specific: wrong code, expired code, tunnel stopped.
4. On success the phone lands on Inbox. The laptop shows "1 phone paired · last seen … · Revoke".
5. Text typed but not sent survives a session expiry.

## 7. Extension side panel
A companion to the desktop app, using the same tokens, 360–400 px wide, dark by default. Top to bottom:
1. **Connection bar:** dot and one line, with the version in mono: "Connected to Harness", "Connecting…", "Offline. Start Harness" (Retry), or "Another browser is connected" (Use this browser).
2. **Current run:** role and company, state, live step, the last five steps, Stop, and **Take over**.
3. **Takeover:** the agent pauses and makes no actions. The card reads "You're driving" in the attention colour, with a note field ("Tell the agent what you did") and a primary "Hand back" that resumes with the note.
4. **Needs you:** compact approval and handoff cards. Submit needs the confirm; codes go in secure inputs.
5. **This site:** host and permission state (Always, Allowed for 58 min, Not allowed), with Allow for 1 hour, Always, Remove, and "Use this tab".
6. **Footer:** "Open Harness" and a collapsed list of agent tabs.

Starting work moves to the desktop app. The panel keeps only "Apply to this job", shown when the current tab is a recognised posting.

## 8. Components
**Primitives:** Button (primary, secondary, ghost, danger; 28, 32, 40 px), IconButton, Input, Textarea, Select, SecureInput, CodeInput, Chip, StatusDot, StatusChip, Badge, Tabs, SegmentedControl, Tooltip, Skeleton, EmptyState, Toast, Dialog, Sheet.

**Composite:** Sidebar, CommandPalette, ContextPanel, StatStrip, FeedRow, DataTable, DraftCard, JobCard, ApprovalCard, HandoffSheet, RunLog, ToolRow, Screenshot, Gauge, RuleRow, Composer.

| Component | Default | Hover / focus | Loading | Empty | Error | Disabled |
|---|---|---|---|---|---|---|
| Button | Per variant | Tint; 2 px accent ring | Spinner replaces the icon, width fixed | – | – | 50%, no pointer |
| DataTable | Ruled rows | Row tint; focused row has an accent left rule | 6 skeleton rows | One sentence and one action | Inline row with Retry | – |
| FeedRow | Icon, title, meta, time | Tint; actions appear | Skeleton line | Stream empty text | Danger icon, first error line | – |
| Job / Draft card | Compact | Focus expands and shows actions | Skeleton card | Queue empty state | Inline error | Dimmed while a decision is in flight |
| ApprovalCard | Screenshot and answers | Row focus ring | Skeleton, "Capturing…" | "No answers captured" with Refresh | "Run failed" banner | Submit disabled while warnings are unacknowledged |
| Secure / Code input | Masked | Accent ring | "Sending…" | – | "Not accepted. Try again" | Cleared and locked after send |
| Screenshot | Image and capture age | Zoom cursor | 16:10 skeleton | "No tab open" | "Could not capture" with Retry | – |
| Toast | Message and action | Pauses on hover | – | – | Persistent, danger icon | – |

## 9. Build order
1. **Tokens and primitives:** done when one reference page shows all primitives in light and dark, passing contrast and keyboard checks.
2. **Shell:** done when the three-zone responsive layout, the sidebar with workspace badges and status dots, the palette groups and the toasts are in place.
3. **X Manager on the system:** done when it uses the shared components and the context panel, with no visual one-offs left in `x/`.
4. **Job Manager read side:** done when Stream, Jobs (search, filters, detail), Tracker and Runs with the live view work on real data.
5. **Queue, approvals, handoffs:** done when job cards swipe, and the approval card with confirm and all three handoffs work on the local test forms, with nothing secret in chat or the stream.
6. **Inbox, Profile, Learned, Settings:** done when the inbox aggregates both workspaces and every Settings section works, including the watchdog gauges.
7. **Phone:** done when pairing, the four-tab layout, swipe, approval with the confirm sheet and OTP entry work through the tunnel.
8. **Extension side panel:** done when connection states, the current run, takeover and handback, and site permissions are rebuilt on the shared tokens.
