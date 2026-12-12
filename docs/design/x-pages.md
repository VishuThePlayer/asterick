# X Manager: Suggestions and Automation pages (2026-12-12)

The user's rule: "I don't want to click to post anymore; automate it." Two pages replace three of today's four tabs. Every post is drawn as an X post card, and under a post autopilot touched there is the work done for it, step by step, with the provider and model that served each step.

Read with `ui-cleanup.md` (the four tabs this replaces) and `x-manager-advice-fable.md`. Another Fable is rebuilding the learner and the reviewer on `feat/learner-v3`; section 6 names what this design needs from it. The 3-round rewrite loop (`ROUNDS` in `autopilot/replies.rs` and `engine/pipeline.rs`, commit f778099) is what section 4 calls rounds.

## 1. Decisions

1. Tabs: **Suggestions** (`/x`) · **Automation** (`/x/automation`) · **Your posts** (`/x/posts`) · **Setup** (`/x/setup`). Replies and Drafts merge into Suggestions. Activity splits: switches, scheduled posts and the log become Automation; medians and the posts table move unchanged to Your posts.
2. One card, `XPostCard`, draws every post: a target, his own post found on X, and a draft that is not on X yet. A reply is drawn as a thread under its target; a quote is drawn with its target embedded, as X does.
3. Replies need no click when autopilot's checks pass. Suggestions shows what is left: targets autopilot held back (with the options it wrote and the reason) and targets it has not reached.
4. Originals and quotes schedule themselves. A draft rests 30 minutes in Suggestions, then goes to X's scheduled list at least 60 minutes ahead. He stops it with Hold before, or on X after.
5. Until the reviewer is rebuilt, the reviewer's numbers decide nothing in the posts gate. Pass/fail checks only, one automatic post a day (section 6).
6. The work under a post is recorded when it happens: a `work_steps` row per step, with its round, and `provider_calls.step_id` on every model call. Nothing is rebuilt from logs.
7. The server writes every summary line in plain words. The UI has no table of check names.
8. Images come straight from `pbs.twimg.com` with `referrerPolicy="no-referrer"`. No proxy, no X fonts, icons or colours.

## 2. Navigation

`x/XLayout.tsx` tabs: Suggestions (`end`, badge = posts only he can settle, `queue.needsUser`), Automation, Your posts, Setup.

`App.tsx` routes: `index → Suggestions`, `automation → Automation`, `posts → YourPosts`, `setup → Setup`. Redirects: `replies`, `drafts`, `queue` → `/x`; `activity`, `autopilot` → `/x/automation`; `performance` → `/x/posts`; `learned` → `/x/setup`.

Other paths to fix: `x/StatusLine.tsx` (stories → `/x`, autopilot → `/x/automation`), `shell/places.ts`, `shell/tasks.ts` (`engine.` and `draft.publish` → `/x`, `x.refresh_own` → `/x/posts`), `shell/WorkingOn.tsx`, `x/usePostedToast.ts`. `phone/PhoneApp.tsx`: the index is `Suggestions`, `/fresh` redirects to `/`, one tab "Suggestions".

| File | Verdict |
|---|---|
| `x/Replies.tsx`, `x/FreshPosts.tsx` | Delete. `tier`, `clock` move to `x/fresh.ts`; `TaskLine`, `Blindness` move to `x/ReplyItem.tsx`; the paste-a-link form moves to `Suggestions.tsx`. |
| `x/XQueue.tsx`, `x/DraftCard.tsx`, `x/DraftList.tsx`, `x/DraftActions.tsx`, `x/QueueHints.tsx`, `x/UpNext.tsx`, `x/StoryHeader.tsx` | Delete. Swipe and key triage go: nothing waits for an approval. The Stories fold and `DraftNextButton` move to the bottom of `Suggestions.tsx`. |
| `x/Activity.tsx` | Delete. `Channel` and `STATUS` move to `Automation.tsx`; `Medians`, `Posts`, `PostDetails` move as they are to new `x/YourPosts.tsx`. `SKIP_REASONS` is deleted (decision 7). |
| `x/LivePosts.tsx`, `x/OnX.tsx`, `x/ReplyStatus.tsx`, `x/DraftEditor.tsx`, `x/draftEdits.ts`, `x/useDraftTriage.ts`, `x/usePublish.ts`, `x/NewsRow.tsx`, `x/Setup.tsx` | Keep. `LivePosts` draws each post with `XPostCard`. |
| New | `x/XPostCard.tsx`, `x/StepTimeline.tsx`, `x/models.ts`, `x/Suggestions.tsx`, `x/ReplyItem.tsx`, `x/DraftItem.tsx`, `x/Automation.tsx`, `x/YourPosts.tsx` |

Run `npx knip` after the routes change and delete what it reports, with its CSS in `x/x.css` (`.draft-card`, `.swipe-hint`, `.up-next`, `.queue-hint`, `.fresh-row`, `.reply-option`, `.source-post`, `.autopilot-row` and their children).

## 3. Suggestions

```
[Your live posts]                         only in a post's first hour (LivePosts)
[On X: posts being checked / needing yes or no]        (OnXStrip, unchanged)

┌ item: reply target ───────────────────────────────────────────┐
│ 42:05  [Reach]  [you: 3 replies, median 1.2K]         Dismiss │
│ ┌ XPostCard: the target, exactly as on X ───────────────────┐ │
│ └─────────────────────────────────────────────────────────── ┘ │
│   │ (me) [From experience] the 7B size is what makes it…      │
│   │      52/280                       [Send now] [Edit]       │
│   │ (me) [Question] did you try it on …                       │
│   │      41/280                       [Send now] [Edit]       │
│ Autopilot did not send: could not see the video.              │
│ [Write again] [Draft a quote]      ▸ How this was made        │
└───────────────────────────────────────────────────────────────┘
┌ item: your post ──────────────────────────────────────────────┐
│ story · techcrunch.com · 2 h ago ↗                            │
│ ┌ XPostCard draft: his avatar, name, "Draft", the text ─────┐ │
│ │   (a quote shows its target embedded, as X does)          │ │
│ └─────────────────────────────────────────────────────────── ┘ │
│ Schedules itself after 18:15. Next free slot on X: 19:30.     │
│ [Hold] [Edit] [Schedule now] [Open in X] [Dismiss]            │
│ ▸ 2 more versions            ▸ How this was made              │
└───────────────────────────────────────────────────────────────┘
[https://x.com/someone/status/…] [Suggest replies]      paste a link, one row
▸ 7 stories to draft from                    [Draft next story]
```

**Order.** Reply targets first, sorted by `byPriority` in `x/fresh.ts` (not late first, then views per minute). Late targets are dimmed and last. Then his posts, grouped by story with `buildQueue` in `x/stories.ts`, best version on the card and the rest folded.

**Reply item.**
- Head: the clock counting to 60 minutes (`timeToLate`, urgent from 20 minutes, "late" after 60), one tier chip (Reach at 100k followers or more, Relationship at 500 to 20k), the "you: N replies, median, best" chip, Dismiss.
- The target as `XPostCard`, with `thread` when options follow so the line runs from its avatar down to them.
- Options from `post.options`: his small avatar on the line, a kind chip, the text at the card's own size, the character count, `Send now` (primary on the first option only), `Edit` (inline `Textarea`, Done / Cancel).
- One state line, the first that applies:

| When | Line | Buttons |
|---|---|---|
| `post.reply` is set | `ReplyStatus`, as today | as today |
| `post.held` is set | "Autopilot did not send: {held.why}." (attention) | Write again · Draft a quote |
| options, no `held` | none | Write again · Draft a quote |
| no options, replies channel running | "Autopilot has not reached this post yet." | Write options now · Draft a quote |
| no options, channel off or paused | "Autopilot replies is off." or "…paused: {reason}." linking to Automation | Write options now · Draft a quote |

- `How this was made`: a `details` that fetches `GET /api/x/trace/reply:{id}` when opened and shows `StepTimeline`. A held target that went three rounds shows the scan line `Round 1 ✗ adds_something · Round 2 ✗ varied_opener · Round 3 ✗ reader_spam` there, each round opening to its options and the check that failed.

**Your-post item.** The draft as `XPostCard draft` with his own name, handle and avatar (`GET /api/x/me`). A quote passes the target as `quoted`. `MediaSuggestion` sits inside the card when the draft has one. The state line comes from `draft.auto`:

| `auto.state` | Line | Buttons |
|---|---|---|
| `waiting` | "Schedules itself after {looks_at}. Next free slot on X: {posts_next_slot}." | Hold · Edit · Schedule now · Open in X · Dismiss |
| `held` | "Held. Autopilot will not schedule this." | Release · Edit · Schedule now · Open in X · Dismiss |
| `skipped` | "Autopilot did not schedule this: {why}." (attention) | Schedule anyway · Edit · Open in X · Dismiss |
| `scheduled` | not listed here; it is at the top of Automation | |
| posts channel off or paused | "Autopilot posts is off. Nothing schedules itself." | Schedule now · Edit · Open in X · Dismiss |

**Actions.**

| Action | For | What happens |
|---|---|---|
| Send now | reply | `POST /api/replies/candidates/{id}/send`. Comma presses Reply under the replies grant. Only `clean` and `one_per_thread` are checked: the age, the pacing and the second reader are his call. It is logged with `actor = you` and counts toward pacing. |
| Schedule now / anyway | post, quote | `POST /api/drafts/{id}/schedule`. Approves with the current text and schedules at the next slot (at least 60 minutes ahead, the gap and window kept, the one-a-day cap not applied). Comma has no grant to press Post, so nothing can go out sooner. |
| Open in X | post, quote | Today's `usePublish`: the composer opens with the text and he presses Post. The one path that needs a click on X. |
| Hold / Release | post, quote | `POST /api/drafts/{id}/hold`. Autopilot leaves a held draft alone. |
| Edit | all | Inline. A reply sends the edited text; a draft keeps the edit through `useDraftText` and an edited draft is held until he schedules it. |
| Dismiss | reply target | Dismisses at once, then a toast with Undo and reasons: `not my topic`, `nothing to add`, `bad options`, `too late`, `sensitive`. The reason is a second call to the same endpoint. |
| Dismiss | draft | `useDraftTriage` as today: Undo, and the reasons it already has. |

**Originals under the no-click rule.** The engine drafts a story every 15 minutes. A draft that clears the interim gate schedules itself: 30 minutes of rest in Suggestions, where Hold is one tap inside Asterick, then at least 60 minutes on X's scheduled list, where Cancel on X still works. So zero clicks to post, one to stop. Known cost: his median for a model-written original is 4 views against 68 for his own, and each weak post lowers the next one's reach. That is why the cap is one a day until the reviewer is proven.

**Empty.** "Nothing needs you. Autopilot is handling the rest." linking to Automation. No empty section headings.

## 4. Automation

```
[●] Replies  On    up to 12 an hour, 4 min apart        [●] Posts  On   interim gate: 1 a day, pass/fail checks only
┌ Replies paused itself: sending a reply failed: Comma is away                    [Resume] ┐
Reading X: every 20 min · 14 accounts → Setup          (or "paused: X showed its login page")

(All 31) (Sent 12) (Skipped 17) (Needs a look 2)

┌ item ─────────────────────────────────────────────────────────────────────────────┐
│ [Sent] reply to @xenovacom · 12 min ago                              Open on X ↗  │
│ ┌ XPostCard: the target ─────────────────────────────────────────────────────────┐│
│ │ │                                                                              ││
│ │ XPostCard: his reply (a draft until it is found on X, then with its counts)    ││
│ └────────────────────────────────────────────────────────────────────────────────┘│
│ ✓ Read           14:01  @xenovacom's profile, without opening a tab               │
│ ✓ Vision         14:05  Described the video's first frame                         │
│                         Gemini · gemini-3.5-flash-lite (key 2) · 1.8 s            │
│ ✓ Rounds                [Round 1 ✗ adds_something] [Round 2 ✗ varied_opener] [Round 3 ✓ sent]
│                         ┆ Round 3                                                 │
│                         ┆ ✓ Writer  14:07  Wrote 3 options, 2 passed your rules   │
│                         ┆      ↳ Gemini · gemini-3.5-flash-lite (key 1) rate limited, left alone for 60 s
│                         ┆      Gemini · gemini-3.5-flash-lite (key 2) · 2.4 s     │
│                         ┆ ✓ Checks  14:07  8 of 8 passed                          │
│                         ┆ ✓ Second reader  14:07  Agrees: makes sense, adds something, not spam
│                         ┆      Groq · openai/gpt-oss-120b · 0.9 s                 │
│ ✓ Action         14:07  Sent the reply                                            │
│ ○ Outcome               412 views at 2 h. 24 h not read yet.                      │
└───────────────────────────────────────────────────────────────────────────────────┘
```

**Top.** The two switches with their state chip and settings tooltip (`Channel`, moved from `Activity.tsx`). A pause shows as a banner with its reason and Resume. Under the Posts switch, the gate in force (`posts_gate.detail`). One line for reading, from `useAuthors().data.reply_loop`, linking to Setup: autopilot cannot reply to what was never read, so a reading pause belongs here.

**Feed.** `GET /api/autopilot/feed`. In-flight rows first (scheduling, sending, scheduled, sent), then newest first. A segmented filter: All · Sent · Skipped · Needs a look (failed, missing, unverified), each with its count. A scheduled row carries `Cancel on X` and `I deleted it`, as today.

**Item.** A head line (status chip, what it is, when, a "you" chip when he pressed the button, Open on X), then the cards, then the timeline, always open.
- Reply: the target with `thread`, then his reply, in one `.xp-convo` box.
- Quote: his post with the target as `quoted`.
- Original: his post alone.
- Skipped with no text chosen: the target alone.

**Timeline rows.** A mark with a shape per state (check, cross, dash, hollow ring), the step's name, the time, one summary line, then the model as served and how long it took. Texts the server writes:

| Step | Passed | Failed or skipped |
|---|---|---|
| Read | "@handle's profile, without opening a tab" · "@handle's profile, in a background tab" · "The thread: 8 replies" · "Web search: 4 results" · "The source: techcrunch.com" | "Could not read the thread: X is showing its login page" · "Web search failed; wrote without it" (skipped) |
| Vision | "Described 2 images" · "Described the video's first frame" · "Used the description from 14:02" | "Could not see the video" |
| Writer | "Wrote 3 options, 2 passed your rules" · "Wrote 3 versions" · "Revised the best version" | "Every option broke your rules" · "The writer could not run: …" |
| Checks | "8 of 8 passed" · "Every claim is backed by the source" | "Failed: the reply did not add anything" with `fail = adds_something` |
| Reviewer | learner-v3's own line | learner-v3's own line |
| Second reader | "Agrees: makes sense, adds something, not spam" | "Disagrees: reads as noise" with `fail = reader_spam` · "Could not answer" |
| Action | "Sent the reply" · "Scheduled on X for Sat 19:30" | "Comma could not press Reply: {note}" · "Skipped: {plain reason}" (skipped) |
| Paused | | "Replies paused itself: {reason}. Resume at the top." |
| Outcome | "412 views at 2 h, 1.9K at 24 h" | "Views not read yet" (waiting) · "Never turned up on your profile" · "Deleted or cancelled on X" |

**Rounds.** Steps that carry a round number collapse into one Rounds row of chips: `Round 1 ✗ adds_something · Round 2 ✗ varied_opener · Round 3 ✓ sent`. The check's name is in mono and its plain words are the chip's tooltip. A failed round is closed; a click opens it to its Writer row (the options it wrote, each with the reason it was dropped), its Checks row (which check failed and why), its Second reader row, and the model on each. The last round is open when it passed. When all three failed, every chip is closed and the Action row says "Skipped: {reason}". One round that passed shows no chips, only its rows. A check no rewrite can pass (`in_time`, `understood`, `not_sensitive`, `one_per_thread`, `target`) ends at round 1: one closed chip, `Round 1 ✗ understood`, and the Action row says skipped. Work with no rounds (options he asked for himself) has no chips. A second pass over the same post (the second reader could not run, so autopilot came back) starts its own block of chips.

**Small steps.** Three things get their own small line so a slow or odd result has a visible cause:
- A model fallback, under the step it happened in, in the attention colour with a turn arrow: "Gemini · gemini-3.5-flash-lite (key 1) rate limited, left alone for 60 s", "Gemini · gemini-3.5-flash-lite: no key is ready", "Groq · openai/gpt-oss-120b timed out after 30 s", "Claude via Relay is not running". The model that did answer is the line after them.
- A press failure: a failed Action row with Comma's own note.
- A pause: a Paused row right after the step that caused it.

**Model names.** `servedBy()` in `x/models.ts`: "Gemini · gemini-3.5-flash-lite (key 2)", "Groq · openai/gpt-oss-120b", "OpenRouter · nvidia/nemotron-3-ultra-550b-a55b:free", "Claude via Relay · haiku" (from `served_by`, what Relay says answered), "GLM · local". The key number is the key's place in `key_envs`, shown only when the provider has more than one.

**Empty.** "Nothing yet. The first pass runs a few minutes after the server starts."

## 5. Data

### 5.1 Migration `0027_x_pages.sql`

```sql
-- What the card shows that was never stored. NULL means the page did not say.
ALTER TABLE posts ADD COLUMN author_name TEXT;
ALTER TABLE posts ADD COLUMN avatar_url TEXT;
ALTER TABLE posts ADD COLUMN verified INTEGER;

-- One step of work on one item, written when it happens.
CREATE TABLE work_steps (
    id          INTEGER PRIMARY KEY,
    trace_id    TEXT    NOT NULL,   -- 'reply:<post id>', 'story:<story id>' or 'draft:<draft id>'
    run         INTEGER NOT NULL,   -- one pass over the item: milliseconds since the epoch at its start
    round       INTEGER,            -- 1 to 3 inside a write round, NULL outside the rounds
    kind        TEXT    NOT NULL CHECK (kind IN ('read', 'vision', 'writer', 'checks', 'review', 'reader', 'action', 'pause')),
    state       TEXT    NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'ok', 'failed', 'skipped')),
    summary     TEXT    NOT NULL DEFAULT '',
    fail        TEXT,               -- the name of the check that failed
    lines       TEXT    NOT NULL DEFAULT '[]',   -- JSON [{ok, label, text}]: options, checks, descriptions
    fallbacks   TEXT    NOT NULL DEFAULT '[]',   -- JSON [text], appended by the router
    started_at  TEXT    NOT NULL,
    finished_at TEXT
);
CREATE INDEX work_steps_trace ON work_steps (trace_id, id);

-- Which step a model call served. Every attempt has a row already, with provider, model, key_env,
-- served_by, outcome, latency and tokens.
ALTER TABLE provider_calls ADD COLUMN step_id INTEGER;
CREATE INDEX provider_calls_step ON provider_calls (step_id);

-- Which writer step wrote an option, so a card shows the newest round's options.
ALTER TABLE reply_suggestions ADD COLUMN step_id INTEGER;

ALTER TABLE autopilot_log ADD COLUMN actor TEXT NOT NULL DEFAULT 'autopilot';  -- or 'you'
ALTER TABLE reply_candidates ADD COLUMN dismissed_why TEXT;
ALTER TABLE drafts ADD COLUMN held_at TEXT;
```

No `trace_id` column on `autopilot_log`: a reply row's trace is `reply:{parent_id}`, a post row's is `story:{story_id}` plus `draft:{draft_id}`. `work_steps` is pruned with the ledger (14 days, `prune_provider_calls`). Older log rows keep their card and get Checks, Action and Outcome from the row itself, with the line "Model details are kept for 14 days."

### 5.2 `crates/core/src/trace.rs` (new)

A task-local, so no engine function gains a parameter and `describe()` is covered too.

```rust
tokio::task_local! { static CURRENT: Trace; }

/// Runs `work` as one pass over the item `id`. Steps and model calls inside it are recorded.
pub async fn scope<F: Future>(store: &Store, id: String, work: F) -> F::Output;
/// Steps begun from now on belong to write round `n`.
pub fn round(n: u32);
/// Opens a step. Model calls are stamped with it until the next `begin`. A no-op outside a scope.
pub async fn begin(kind: Kind) -> Step;
impl Step {
    pub async fn end(self, state: State, summary: impl Into<String>, fail: Option<&str>, lines: Vec<Line>);
}
/// A step with no duration: an action or a pause. It does not take over the model calls.
pub async fn event(kind: Kind, state: State, summary: impl Into<String>);
/// The open step, for the router.
pub fn step_id() -> Option<i64>;
/// One fallback line on the open step.
pub async fn fallback(text: String);
```

Rule for everything inside a scope: steps run one after another, and nothing spawns a task that calls a model. A spawned call still works; it only loses its step.

### 5.3 Call sites

| Where | Change |
|---|---|
| `providers/router.rs` `Router::note` | `NewCall` gains `step: trace::step_id()`; `Store::record_call` writes `step_id`. |
| `providers/router.rs` `Router::chat`, `Router::describe` | On `Miss::Skipped(reason)` and on a `Miss::Failed` that falls back: `trace::fallback("{Provider} · {model}: {reason}")`. |
| `providers/router.rs` `with_keys` | When a key is held and another is tried: `trace::fallback("{Provider} · {model} (key {n}) {what}, left alone for {hold}")`. |
| `providers/router.rs` | New `Router::key_number(provider, env) -> Option<usize>` from `self.keys`: 1-based, `None` when the provider has one key. `providers/config.rs`: `Provider::label()`. |
| `store/authors.rs`, the `INSERT INTO reply_candidates` | In the same transaction, a finished `read` step on `reply:{post id}`: "@handle's profile, without opening a tab" when `timeline.via` is `html`, "in a background tab" when `page`. |
| `autopilot/replies.rs` `tick` | After `pick`: `trace::scope(store, format!("reply:{}", post.id), …)`. In the `ROUNDS` loop: `trace::round(round)`. Save each round's kept options (the insert `Write::ReplySuggestions` does in `store/tasks.rs`, with the writer's `step_id`). |
| `engine/reply.rs` `suggest_for_candidate`, `suggest` | A `read` step around the thread read, only when it reads. |
| `engine/reply.rs` `generate` | A `read` step around `web_search`; a `vision` step around `seen::look`, only when the post has pictures (lines: one per picture, "described earlier by {model}" when it came from `image_notes`); a `writer` step around `write_options` and the checks that follow (lines: each kept option with its kind, each rejected one with its reason). |
| `engine/seen.rs` `describe` | `save_image_note` stores the model that served the open step (`SELECT provider, COALESCE(served_by, model) FROM provider_calls WHERE step_id = ?1 AND outcome = 'ok' ORDER BY id DESC LIMIT 1`) instead of the word "vision". |
| `autopilot/replies.rs` `judge` | A `checks` step for `reply_checks` (lines: every check; `fail`: the first failed name). A `reader` step around `reader::read_reply`. |
| `autopilot/replies.rs` `send`, `skipped`, `fail`, `bridge_trouble` | `trace::event(Action, …)` for sent, skipped and a failed press; `trace::event(Pause, Failed, …)` next to every `pause_autopilot`. Same in `autopilot/posts.rs` `schedule`, `fail`. |
| `tasks/handlers.rs` `Suggest::run`, `Quote::run` | The same `reply:{post id}` scope, so options he asked for show their work too. |
| `engine/pipeline.rs` `run` | `trace::scope("story:{story_id}")`; `trace::round(round)` in the loop. In `attempt`: a `writer` step around `write::write`, a `checks` step for `keep_passing`, the reviewer's step (section 6). In `keep`: a `checks` step around `verify::unsupported_claim`. In `improve`: a `writer` step, "Revised the best version". |
| `autopilot/posts.rs` `tick` | `trace::scope("draft:{id}")` around `model_checks` and `schedule`: a `read` step for `material::gather`, a `checks` step for the claims, a `reader` step. |
| `store/xlab.rs` `write_timeline` | Insert `author_name`, `avatar_url`, `verified`. Existing rows get them from a second statement like `fix_quote` (`UPDATE posts SET author_name = COALESCE(?2, author_name), …`), so `ON CONFLICT DO NOTHING` still counts new posts. `xlab::Post` gains `avatar: Option<String>` and `verified: Option<bool>`, both `#[serde(default)]`. |
| `comma/lib/page-scripts-extra.ts`, `comma/lib/x-html.ts` | `XPost` gains `avatar` (the article's own `pbs.twimg.com/profile_images/` image, not the quoted post's) and `verified` (the verified icon in the name block; `null` when the markup does not carry it). Selectors not checked against the live page. |
| `store/providers.rs` `prune_provider_calls` | Also `DELETE FROM work_steps WHERE started_at < ?1`. |

### 5.4 API

| Endpoint | Shape |
|---|---|
| `GET /api/autopilot/feed?limit=40&before={log id}` | `AutomationItem[]` |
| `GET /api/x/trace/{trace_id}` | `Step[]`, no outcome step. `draft:{id}` also returns its story's steps. |
| `GET /api/x/me` | `XAuthor`, from his newest stored post |
| `GET /api/replies/candidates` | `FreshPost` gains `card: XPost`, `options: ReplyOption[]` (the newest writer step's, unused), `held: { fail, why } \| null` (the newest skipped log row for the post) |
| `GET /api/drafts` | `Draft` gains `target: XPost \| null`, `auto: DraftAuto \| null` |
| `GET /api/me/posts` | each row gains `card: XPost` |
| `GET /api/autopilot` | gains `posts_next_slot`, `posts_gate: { mode: "interim" \| "full"; detail }`; `log` is dropped once the feed is used |
| `POST /api/replies/candidates/{id}/send` | `{ text, suggestion_id? }` → `AutopilotRow`. A `reply.send` task answered with `answer_when_done`, like `compose`. A failed press is an error toast; only a login wall pauses the channel. |
| `POST /api/replies/candidates/{id}/dismiss` | optional `{ reason }`; a second call only sets the reason |
| `POST /api/drafts/{id}/schedule` | optional `{ text }` → `AutopilotRow` |
| `POST /api/drafts/{id}/hold` | `{ held: boolean }` |

One builder, `store/xcard.rs`, makes every `XPost`: `posts` joined to its newest `metric_snapshots` row. A picture of a post whose `media_type` is `video` or `gif` is that kind's first frame.

The feed handler loads the log rows, then per row the steps of its trace with their calls (`provider_calls` by `step_id`), in `id` order, and appends one `outcome` step from the row. A `running` step older than 10 minutes is returned as failed, "Did not finish." Rows with no steps get `checks` and `action` steps built from the row.

Types for `ui/src/api.ts`:

```ts
export type XMedia = { kind: "image" | "video" | "gif"; /** The picture, or a video's first frame. */ url: string };
export type XAuthor = { handle: string; name: string | null; avatar_url: string | null; /** Null when the page did not say. */ verified: boolean | null };
export type XQuoted = { id: string | null; handle: string | null; text: string | null; media: XMedia[] };
export type XPost = XAuthor & {
  id: string;
  posted_at: string | null;
  text: string;
  media: XMedia[];
  quoted: XQuoted | null;
  counts: { replies: number | null; reposts: number | null; likes: number | null; views: number | null };
  /** When the counts were read. */
  captured_at: string | null;
};

export type ModelCall = {
  provider: "glm" | "gemini" | "groq" | "openrouter" | "relay";
  model: string;
  /** What Relay says answered. */
  served_by: string | null;
  /** The key's place in key_envs, when the provider has more than one. */
  key: number | null;
  outcome: "ok" | "rate_limited" | "server_error" | "timeout" | "down" | "error";
  ms: number;
  tokens_in: number;
  tokens_out: number;
};
export type StepKind = "read" | "vision" | "writer" | "checks" | "review" | "reader" | "action" | "pause" | "outcome";
export type StepState = "ok" | "failed" | "skipped" | "waiting";
export type Step = {
  id: string;
  /** One pass over the post; round numbers start again in each. */
  run: number;
  /** 1 to 3 inside a write round, null outside the rounds. */
  round: number | null;
  kind: StepKind;
  state: StepState;
  at: string | null;
  summary: string;
  /** The check that failed, by name: "adds_something". */
  fail: string | null;
  lines: { ok: boolean | null; label: string; text: string }[];
  /** Providers and keys that were tried or passed over before the one that answered. */
  fallbacks: string[];
  calls: ModelCall[];
};
export type AutomationItem = {
  row: AutopilotRow; // gains actor: "autopilot" | "you"
  /** The post answered or quoted. */
  target: XPost | null;
  /** His post once it is found on X; until then the page draws row.text as a draft. */
  sent: XPost | null;
  steps: Step[];
};

export type ReplyOption = { id: number; kind: string; text: string };
export type DraftAuto =
  | { state: "waiting"; looks_at: string }
  | { state: "held" }
  | { state: "skipped"; why: string }
  | { state: "scheduled"; at: string; log_id: number };
```

Steps hold only what was produced (options, descriptions, verdicts), never a prompt or what he taught the writer.

## 6. The posts gate until the reviewer is fixed

Today `post_checks` asks for reviewer total 8.0, voice 8, grounding 10 and risk at most 2. That reviewer ranks his real posts below drafts, so the gate either blocks everything or passes the wrong draft. Until `feat/learner-v3` says its reviewer is calibrated, `autopilot/posts.rs` runs this interim gate:

1. Out of the gate: `score`, `voice`, `grounding`, `risk`, `reviewer`. The numbers stay on the draft and in the Reviewer step, marked "not used for the decision".
2. Kept, all pass/fail: `house_rules`, `duplicate`, `one_per_story`, `fresh`, `source_understood`, `source_readable`, `claims_verified`, and the second reader's three answers (`reader_supported`, `reader_mute`, `reader_embarrass`), which cover grounding and risk with a model that did not write the draft.
3. New check `rested`: the draft is at least `hold_minutes` old (30) and not held. This is the undo window inside Asterick.
4. Pace: `interim_per_day = 1`; the window, the 3 h gap and the 60-minute lead are unchanged. `PostSettings` gains `hold_minutes` and `interim_per_day`.
5. Order among drafts that pass: newest story first, then the writer's own order. Not by reviewer total.
6. The existing pauses stay (a failed press, two in a row that never went out).

What this design needs from learner-v3, named and not designed:

```rust
// Read by posts::blocked / posts::tick and shown as posts_gate on the Automation page.
pub struct Calibration { pub ready: bool, pub detail: String }   // detail in plain words
impl Store { pub async fn reviewer_calibration(&self) -> Result<Calibration, StoreError>; }

// Called by posts::tick once ready: which of the passing drafts he would post, and why in one line.
pub async fn pick(model: &dyn ModelClient, store: &Store, drafts: &[PostCandidate]) -> Result<Option<(DraftId, String)>, ReviewError>;
```

- When `ready` is true the gate turns `full`: `pick` chooses the draft and `per_day` replaces `interim_per_day`. Until the function exists, `posts.rs` uses a stub that answers `ready: false, "the reviewer is being rebuilt"`.
- The reviewer takes the `&dyn ModelClient` it is given and calls it inline, with no spawned task, so its calls land on the open step.
- The reviewer opens `trace::begin(Kind::Review)` and ends it with one plain line and its verdict per draft as `lines`.
- `drafts.score` and `drafts.scores.risk` keep their meaning, or learner-v3 says what replaces them. The UI reads nothing else from the reviewer.
- Signals this build leaves for the learner: `autopilot_log.actor = 'you'` (he sent or scheduled it himself), `reply_candidates.dismissed_why`, `drafts.held_at`, and the draft reject reasons as today.

## 7. Code

### 7.1 `ui/src/x/XPostCard.tsx`

```tsx
import { BadgeCheck, ChartNoAxesColumn, Heart, MessageCircle, Play, Repeat2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { XAuthor, XMedia, XPost, XQuoted } from "../api";
import { ago, count } from "../format";
import { cx } from "../ui/cx";

/** "now", "12m", "3h", then "Dec 11": the way X writes a post's age. */
function xTime(iso: string): string {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

const TOKEN = /(https?:\/\/\S+|[@#][\p{L}\p{N}_]+)/gu;

/** Links, mentions and hashtags in the link colour; the split puts them at the odd places. */
function rich(text: string): ReactNode[] {
  return text.split(TOKEN).map((part, index) => (index % 2 ? <span key={index} className="xp-link">{part}</span> : part));
}

/** A post that is not on X yet, as his own. */
export function draftPost(me: XAuthor, text: string, quoted: XQuoted | null = null): XPost {
  return { ...me, id: "draft", posted_at: null, text, media: [], quoted, counts: { replies: null, reposts: null, likes: null, views: null }, captured_at: null };
}

/** A post as the box X draws for a quoted post. */
export function asQuoted(post: XPost): XQuoted {
  return { id: post.id, handle: post.handle, text: post.text, media: post.media };
}

type Props = {
  post: XPost;
  /** Draws the line from the avatar down to the reply that follows. */
  thread?: boolean;
  /** Not on X yet: "Draft" where the time would be, and no counts. */
  draft?: boolean;
  /** Under the text: a draft's editor or media suggestion. */
  children?: ReactNode;
};

/** One post laid out as X lays it out, in our own markup and tokens. */
export function XPostCard({ post, thread, draft, children }: Props) {
  const name = post.name ?? post.handle;
  const time = draft ? "Draft" : post.posted_at ? xTime(post.posted_at) : null;
  return (
    <article className={cx("xp", thread && "xp-thread", draft && "xp-draft")} aria-label={draft ? "Your draft" : `Post by @${post.handle}`}>
      <div className="xp-side">
        <Avatar name={name} src={post.avatar_url} />
      </div>
      <div className="xp-main">
        <header className="xp-head">
          <span className="xp-name truncate">{name}</span>
          {post.verified && <BadgeCheck className="xp-verified" aria-label="Verified" />}
          <span className="xp-handle truncate">@{post.handle}</span>
          {time && <span className="xp-dot" aria-hidden="true">·</span>}
          {time && draft && <span className="xp-time">{time}</span>}
          {time && !draft && (
            <a className="xp-time" href={`https://x.com/${post.handle}/status/${post.id}`} target="_blank" rel="noreferrer" title={post.posted_at ? new Date(post.posted_at).toLocaleString() : undefined}>
              {time}
            </a>
          )}
        </header>
        {post.text && <p className="xp-text">{rich(post.text)}</p>}
        <Media media={post.media} />
        {post.quoted && <Quoted quoted={post.quoted} />}
        {children}
        {!draft && <Counts post={post} />}
      </div>
    </article>
  );
}

/** The picture, or the first letter when there is none or it will not load. */
export function Avatar({ name, src, small }: { name: string; src: string | null; small?: boolean }) {
  const [broken, setBroken] = useState(false);
  const classes = cx("xp-avatar", small && "xp-avatar-sm");
  if (src && !broken) return <img className={classes} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  return <span className={classes} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
}

function Media({ media }: { media: XMedia[] }) {
  const shown = media.slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <div className="xp-media" data-count={shown.length}>
      {shown.map((item) => (
        <span key={item.url} className="xp-media-item">
          <img src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
          {item.kind !== "image" && (
            <>
              <span className="xp-play"><Play aria-hidden="true" /></span>
              <span className="xp-media-tag" title="Asterick sees only this first frame">{item.kind === "gif" ? "GIF" : "Video"} · first frame</span>
            </>
          )}
        </span>
      ))}
    </div>
  );
}

function Quoted({ quoted }: { quoted: XQuoted }) {
  return (
    <div className="xp-quote">
      <header className="xp-head">
        <Avatar small name={quoted.handle ?? "?"} src={null} />
        <span className="xp-name truncate">{quoted.handle ? `@${quoted.handle}` : "Quoted post"}</span>
      </header>
      {quoted.text ? <p className="xp-text">{rich(quoted.text)}</p> : <p className="xp-text xp-unread">The quoted post could not be read.</p>}
      <Media media={quoted.media} />
    </div>
  );
}

const shown = (value: number | null) => (value === null ? "" : count(value));

/** The counts as they were read; nothing here can be pressed. */
function Counts({ post }: { post: XPost }) {
  const { replies, reposts, likes, views } = post.counts;
  return (
    <footer className="xp-counts" title={post.captured_at ? `Counts read ${ago(post.captured_at)}` : "Counts not read yet"}>
      <span><MessageCircle aria-hidden="true" /><span className="sr-only">Replies</span>{shown(replies)}</span>
      <span><Repeat2 aria-hidden="true" /><span className="sr-only">Reposts</span>{shown(reposts)}</span>
      <span><Heart aria-hidden="true" /><span className="sr-only">Likes</span>{shown(likes)}</span>
      <span><ChartNoAxesColumn aria-hidden="true" /><span className="sr-only">Views</span>{shown(views)}</span>
    </footer>
  );
}
```

### 7.2 CSS, appended to `ui/src/x/x.css`

Existing tokens only, so both themes work. The card sits on `--bg` inside an item on `--surface`: what is on X reads as inset, what Asterick wrote sits around it.

```css
/* X post card: X's layout in our own markup. 40 px avatar, 12 px gutter, 15/20 text, 16 px media corners. */
.xp { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 0 var(--s-3); padding: var(--s-3) var(--s-4); border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--bg); color: var(--text); font: 400 15px/20px var(--sans); }
.xp-draft { border-style: dashed; }
.xp-side { display: flex; flex-direction: column; align-items: center; }
.xp-thread { padding-bottom: 0; }
.xp-thread > .xp-main { padding-bottom: var(--s-3); }
.xp-thread > .xp-side::after { content: ""; flex: 1; width: 2px; margin-top: var(--s-1); background: var(--line); }
.xp-avatar { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--surface-2); color: var(--text-2); font-weight: 600; object-fit: cover; }
.xp-avatar-sm { width: 20px; height: 20px; font: 600 11px/1 var(--sans); }
.xp-main { display: grid; align-content: start; gap: var(--s-1); min-width: 0; }
.xp-head { display: flex; align-items: center; gap: var(--s-1); min-width: 0; }
.xp-name { flex: 0 1 auto; min-width: 0; font-weight: 700; }
.xp-verified { flex: none; width: 18px; height: 18px; color: var(--info); }
.xp-handle { flex: 0 1 auto; min-width: 2rem; }
.xp-handle, .xp-dot, .xp-time { color: var(--text-3); }
.xp-dot, .xp-time { flex: none; }
a.xp-time:hover { text-decoration: underline; }
.xp-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.xp-link { color: var(--info); }
.xp-unread { color: var(--text-3); }

.xp-media { display: grid; gap: 2px; margin-top: var(--s-2); overflow: hidden; border: 1px solid var(--line); border-radius: var(--r-lg); aspect-ratio: 16 / 9; }
.xp-media[data-count="1"] { aspect-ratio: auto; }
.xp-media[data-count="1"] img { max-height: 320px; }
.xp-media:not([data-count="1"]) { grid-template: 1fr 1fr / 1fr 1fr; }
.xp-media[data-count="2"] { grid-template-rows: 1fr; }
.xp-media[data-count="3"] .xp-media-item:first-child { grid-row: span 2; }
.xp-media-item { position: relative; min-height: 0; background: var(--surface-2); }
.xp-media-item img { display: block; width: 100%; height: 100%; object-fit: cover; }
/* White on the scrim over a photo is right in both themes. */
.xp-play { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
.xp-play svg { width: 48px; height: 48px; padding: 14px; border-radius: 50%; background: var(--scrim); color: #fff; fill: currentColor; }
.xp-media-tag { position: absolute; left: var(--s-2); bottom: var(--s-2); padding: 0 var(--s-1); border-radius: 4px; background: var(--scrim); color: #fff; font: var(--t-meta); }

.xp-quote { display: grid; gap: var(--s-1); margin-top: var(--s-2); padding: var(--s-3); border: 1px solid var(--line); border-radius: var(--r-lg); }
.xp-quote .xp-text { display: -webkit-box; -webkit-line-clamp: 6; -webkit-box-orient: vertical; overflow: hidden; }
.xp-counts { display: flex; justify-content: space-between; max-width: 26.5rem; margin-top: var(--s-2); color: var(--text-3); font: 400 13px/16px var(--sans); font-variant-numeric: tabular-nums; }
.xp-counts > span { display: inline-flex; align-items: center; gap: var(--s-1); min-width: 3rem; }
.xp-counts svg { width: 18px; height: 18px; }

/* A post and the reply under it, in one box, as X's conversation view. */
.xp-convo { overflow: hidden; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--bg); }
.xp-convo > .xp { border: 0; border-radius: 0; background: none; }
.xp-convo > .xp + .xp { padding-top: var(--s-1); }

/* one item on Suggestions or Automation */
.sg-list { display: grid; gap: var(--s-4); }
.sg-item { display: grid; gap: var(--s-3); padding: var(--s-4); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); transition: opacity var(--dur-fast); }
.sg-item.late { opacity: 0.6; }
.sg-item.late:hover, .sg-item.late:focus-within { opacity: 1; }
.sg-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.sg-head > .btn:last-child { margin-left: auto; }
/* 36 px puts the line under the middle of the card's avatar: 1 border + 16 padding + 20 - 1. */
.sg-options { display: grid; gap: var(--s-3); margin-left: 36px; padding-left: var(--s-4); border-left: 2px solid var(--line); }
.sg-option { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: var(--s-1) var(--s-2); }
.sg-option > :not(.xp-avatar) { grid-column: 2; }
.sg-option-text { font: 400 15px/20px var(--sans); white-space: pre-wrap; overflow-wrap: anywhere; }
.sg-option-foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.sg-option-foot > .mono { margin-right: auto; }
.sg-state { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); color: var(--text-2); font: var(--t-caption); }
.sg-state[data-tone="attention"] > span { color: var(--attention); }
.sg-work > summary { cursor: pointer; }
.sg-work > .steps { margin-top: var(--s-2); }

/* the work done for one post */
.steps { display: grid; margin: 0; padding: 0; list-style: none; }
.step { position: relative; display: grid; grid-template-columns: 18px 6.5rem 2.75rem minmax(0, 1fr); gap: 0 var(--s-2); align-items: start; padding: 3px 0; font: var(--t-caption); }
.step::before { content: ""; position: absolute; left: 8px; top: 0; bottom: 0; width: 2px; background: var(--line); }
.step:first-child::before { top: 12px; }
.step:last-child::before { bottom: auto; height: 12px; }
.step:only-child::before { display: none; }
.step-mark { position: relative; display: grid; place-items: center; width: 18px; height: 18px; border: 2px solid var(--line); border-radius: 50%; background: var(--surface); color: var(--text-3); }
.step-mark svg { width: 10px; height: 10px; stroke-width: 3; }
.step[data-state="ok"] > .step-mark { border-color: var(--accent); color: var(--accent); }
.step[data-state="failed"] > .step-mark { border-color: var(--danger); color: var(--danger); }
.step[data-state="waiting"] > .step-mark { border-style: dashed; }
.step-kind { color: var(--text-2); font-weight: 500; }
.step-time { text-align: right; }
.step-body { display: grid; gap: 2px; min-width: 0; }
.step-summary { overflow-wrap: anywhere; }
.step-summary code { margin-left: var(--s-2); }
.step[data-state="failed"] > .step-body > .step-summary { color: var(--danger); }
.step[data-state="skipped"] > .step-body > .step-summary, .step[data-state="waiting"] > .step-body > .step-summary { color: var(--text-2); }
.step-model { color: var(--text-2); }
.step-fallback { display: flex; align-items: center; gap: var(--s-1); color: var(--attention); font: var(--t-meta); }
.step-fallback svg { flex: none; width: 12px; height: 12px; }
.step-lines > summary { cursor: pointer; }
.step-lines ul { display: grid; gap: 2px; margin-top: 2px; padding-left: var(--s-3); border-left: 2px solid var(--line); }
.step-lines li { color: var(--text-2); overflow-wrap: anywhere; }
.step-lines li[data-ok="false"] { color: var(--danger); }

.round-chips { display: flex; flex-wrap: wrap; gap: var(--s-1); }
.round-chip { display: inline-flex; align-items: center; gap: var(--s-1); height: 22px; padding: 0 var(--s-2); border: 1px solid var(--line); border-radius: var(--r-xs); background: none; color: var(--text-2); font: var(--t-meta); }
.round-chip:hover { background: var(--hover); }
.round-chip[aria-expanded="true"] { border-color: var(--text-3); background: var(--hover); color: var(--text); }
.round-chip svg { width: 12px; height: 12px; stroke-width: 3; }
.round-chip[data-state="ok"] svg { color: var(--accent); }
.round-chip[data-state="failed"] svg { color: var(--danger); }
.round-steps { margin-top: var(--s-1); padding-left: var(--s-2); border-left: 2px dashed var(--line); }

@media (max-width: 639px) {
  .step { grid-template-columns: 18px minmax(0, 1fr); }
  .step-kind, .step-body { grid-column: 2; }
  .step-time { display: none; }
  .sg-options { margin-left: var(--s-2); }
}
```

### 7.3 `ui/src/x/models.ts`

```ts
import type { ModelCall } from "../api";

const PROVIDER: Record<ModelCall["provider"], string> = { gemini: "Gemini", groq: "Groq", openrouter: "OpenRouter", relay: "Claude via Relay", glm: "GLM" };

/** "Gemini · gemini-3.5-flash-lite (key 2)": the provider and the model that answered. */
export function servedBy(call: ModelCall): string {
  if (call.provider === "glm") return "GLM · local";
  const model = (call.served_by ?? call.model).replace(/^claude:/, "");
  return `${PROVIDER[call.provider]} · ${model}${call.key ? ` (key ${call.key})` : ""}`;
}
```

### 7.4 `ui/src/x/StepTimeline.tsx`

```tsx
import { Check, CornerDownRight, Minus, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { Step, StepKind, StepState } from "../api";
import { servedBy } from "./models";

const LABEL: Record<StepKind, string> = {
  read: "Read", vision: "Vision", writer: "Writer", checks: "Checks", review: "Reviewer",
  reader: "Second reader", action: "Action", pause: "Paused", outcome: "Outcome",
};
/** A shape per state, so colour is never the only signal. Waiting is the empty ring. */
const MARK: Record<StepState, ReactNode> = { ok: <Check />, failed: <X />, skipped: <Minus />, waiting: null };

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

type Round = { key: string; n: number; steps: Step[] };

/** Steps outside a round stand alone; the rounds between them become one block. */
function blocks(steps: Step[]): (Step | Round[])[] {
  const out: (Step | Round[])[] = [];
  for (const step of steps) {
    if (step.round === null) {
      out.push(step);
      continue;
    }
    const last = out[out.length - 1];
    let rounds: Round[];
    if (Array.isArray(last)) rounds = last;
    else {
      rounds = [];
      out.push(rounds);
    }
    const key = `${step.run}:${step.round}`;
    const round = rounds.find((other) => other.key === key);
    if (round) round.steps.push(step);
    else rounds.push({ key, n: step.round, steps: [step] });
  }
  return out;
}

const failedIn = (round: Round) => round.steps.find((step) => step.state === "failed");

type Props = { steps: Step[]; /** What the round that passed led to: "sent", "scheduled", "kept". */ verdict?: string };

/** The work done for one post, oldest first: each step, who served it, and each write round. */
export function StepTimeline({ steps, verdict = "passed" }: Props) {
  if (steps.length === 0) return <p className="quiet">No work was recorded for this post.</p>;
  return (
    <ol className="steps" aria-label="Work done for this post">
      {blocks(steps).map((block) =>
        Array.isArray(block) ? <Rounds key={block[0]?.key} rounds={block} verdict={verdict} /> : <StepRow key={block.id} step={block} />,
      )}
    </ol>
  );
}

/** "Round 1 ✗ adds_something · Round 2 ✗ varied_opener · Round 3 ✓ sent": failed rounds closed, the one that passed open. */
function Rounds({ rounds, verdict }: { rounds: Round[]; verdict: string }) {
  const last = rounds[rounds.length - 1];
  const [open, setOpen] = useState<string | null>(last && !failedIn(last) ? last.key : null);
  // One round that passed needs no chips: its steps are the story.
  if (rounds.length === 1 && last && !failedIn(last)) return <>{last.steps.map((step) => <StepRow key={step.id} step={step} />)}</>;
  const shown = rounds.find((round) => round.key === open);

  return (
    <li className="step" data-state={last && failedIn(last) ? "failed" : "ok"}>
      <span className="step-mark" aria-hidden="true">{last && failedIn(last) ? <X /> : <Check />}</span>
      <span className="step-kind">Rounds</span>
      <span className="step-time mono" />
      <div className="step-body">
        <div className="round-chips">
          {rounds.map((round) => {
            const failed = failedIn(round);
            return (
              <button key={round.key} type="button" className="round-chip" data-state={failed ? "failed" : "ok"} aria-expanded={round.key === open} title={failed?.summary} onClick={() => setOpen(round.key === open ? null : round.key)}>
                Round {round.n}
                {failed ? <X aria-label="failed" /> : <Check aria-label="passed" />}
                {failed ? (failed.fail ?? LABEL[failed.kind].toLowerCase()) : verdict}
              </button>
            );
          })}
        </div>
        {shown && (
          <ol className="steps round-steps" aria-label={`Round ${shown.n}`}>
            {shown.steps.map((step) => <StepRow key={step.id} step={step} openLines />)}
          </ol>
        )}
      </div>
    </li>
  );
}

function StepRow({ step, openLines = false }: { step: Step; openLines?: boolean }) {
  const served = step.calls.filter((call) => call.outcome === "ok");
  const models = [...new Set(served.map(servedBy))];
  const seconds = served.reduce((sum, call) => sum + call.ms, 0) / 1000;
  return (
    <li className="step" data-state={step.state}>
      <span className="step-mark" aria-hidden="true">{MARK[step.state]}</span>
      <span className="step-kind">{LABEL[step.kind]}</span>
      <span className="step-time mono">{step.at ? clock(step.at) : ""}</span>
      <div className="step-body">
        <span className="step-summary">
          {step.summary}
          {step.fail && <code>{step.fail}</code>}
        </span>
        {step.fallbacks.map((text) => (
          <span key={text} className="step-fallback">
            <CornerDownRight aria-hidden="true" />
            {text}
          </span>
        ))}
        {models.length > 0 && <span className="step-model mono">{models.join(", ")} · {seconds.toFixed(1)} s</span>}
        {step.lines.length > 0 && (
          <details className="step-lines" open={openLines}>
            <summary className="mono">{step.lines.length === 1 ? "1 detail" : `${step.lines.length} details`}</summary>
            <ul>
              {step.lines.map((line, index) => (
                <li key={index} data-ok={line.ok === null ? undefined : String(line.ok)}>
                  <span className="mono">{line.label}</span> {line.text}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </li>
  );
}
```

### 7.5 `ui/src/x/Suggestions.tsx` and `ui/src/x/ReplyItem.tsx` (skeleton)

```tsx
/** What is left for him: reply targets first, then his posts waiting to schedule themselves. */
export function Suggestions() {
  const fresh = useFreshPosts();
  const drafts = useDrafts();
  const triage = useDraftTriage();
  const me = useMe(); // GET /api/x/me, staleTime Infinity; { handle: "you", name: null, avatar_url: null, verified: null } until it loads
  const now = useNow();
  const minute = useNow(60_000); // the order moves once a minute, so a row does not jump under the pointer
  const targets = byPriority((fresh.data ?? []).filter((post) => post.reply || new Date(post.expires_at).getTime() > now), minute);
  const waiting = drafts.data?.filter((draft) => !triage.isHeld(draft) && draft.auto?.state !== "scheduled");
  const queue = waiting ? buildQueue(waiting) : null;

  return (
    <ScrollPage>
      <LivePosts />
      {queue && <OnXStrip rows={queue.onX} />}
      {(fresh.isLoading || drafts.isLoading) && <SkeletonList rows={2} height={220} />}
      <ul className="sg-list">
        {targets.map((post) => <ReplyItem key={post.id} post={post} me={me} now={now} />)}
        {queue?.stories.map((story) => <DraftItem key={story.key} story={story} me={me} onDiscard={triage.discard} />)}
      </ul>
      {queue && targets.length === 0 && queue.stories.length === 0 && (
        <EmptyState title="Nothing needs you.">
          Autopilot is handling the rest. <Link className="link" to="/x/automation">See what it did.</Link>
        </EmptyState>
      )}
      <PasteLink /> {/* the form and LinkResult from Replies.tsx; the result's post drawn with XPostCard */}
      <Stories /> {/* the Stories fold and DraftNextButton from XQueue.tsx */}
    </ScrollPage>
  );
}
```

```tsx
export function ReplyItem({ post, me, now }: { post: FreshPost; me: XAuthor; now: number }) {
  const { send, write, quote, dismiss } = useReplyItem(post); // mutations; each invalidates ["fresh-posts"] and toasts its error
  const late = isLate(post, now);
  const label = tier(post.followers);

  return (
    <li className={cx("sg-item", late && "late")}>
      <div className="sg-head">
        <span className={cx("fresh-clock", !late && isUrgent(post, now) && "urgent")} title={late ? "Over an hour old: a reply here is seen less" : "Time left before the post is an hour old"}>
          {late ? "late" : clock(timeToLate(post, now))}
        </span>
        {label && <Chip tone={label === "Reach" ? "info" : "accent-soft"}>{label}</Chip>}
        {post.replies_sent > 0 && (
          <Chip tone="accent-soft" title="Your replies to this account">
            you: {post.replies_sent} {post.replies_sent === 1 ? "reply" : "replies"}, median {count(post.median_views)}, best {count(post.max_views)} views
          </Chip>
        )}
        <Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button>
      </div>

      <XPostCard post={post.card} thread={post.options.length > 0} />

      {post.options.length > 0 && (
        <ul className="sg-options">
          {post.options.map((option, index) => (
            <OptionRow key={option.id} option={option} me={me} primary={index === 0} busy={send.isPending} onSend={(text) => send.mutate({ text, suggestion_id: option.id })} />
          ))}
        </ul>
      )}

      {!post.reply && (
        <div className="sg-state" data-tone={post.held ? "attention" : undefined}>
          <StateLine post={post} /> {/* the table in section 3; renders a span, or nothing */}
          <Button size="sm" loading={write.isPending || (post.suggest !== null && isOpen(post.suggest))} onClick={() => write.mutate()}>
            {post.options.length > 0 ? "Write again" : "Write options now"}
          </Button>
          <Button size="sm" variant="ghost" loading={quote.isPending || (post.quote !== null && isOpen(post.quote))} onClick={() => quote.mutate()}>
            Draft a quote
          </Button>
        </div>
      )}
      <Work trace={`reply:${post.id}`} />
      <ReplyStatus post={post} />
    </li>
  );
}

/** One reply he can send as it is: his avatar on the thread line, the text, and one tap. */
function OptionRow({ option, me, primary, busy, onSend }: { option: ReplyOption; me: XAuthor; primary: boolean; busy: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useState(option.text);
  const [editing, setEditing] = useState(false);
  const length = [...text].length;
  return (
    <li className="sg-option">
      <Avatar small name={me.name ?? me.handle} src={me.avatar_url} />
      <Chip>{KIND_LABEL[option.kind] ?? option.kind}</Chip>
      {editing ? (
        <DraftEditor initial={text} onSave={(next) => { setText(next); setEditing(false); }} onCancel={() => setEditing(false)} />
      ) : (
        <>
          <p className="sg-option-text">{text}</p>
          <div className="sg-option-foot">
            <span className={length > 280 ? "mono over" : "mono"}>{length}/280</span>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
            <Button size="sm" variant={primary ? "primary" : "secondary"} icon={Send} loading={busy} disabled={length > 280} onClick={() => onSend(text)}>Send now</Button>
          </div>
        </>
      )}
    </li>
  );
}

/** "How this was made": the post's steps, fetched when opened. Shared with DraftItem. */
export function Work({ trace }: { trace: string }) {
  const [open, setOpen] = useState(false);
  const steps = useQuery({ queryKey: ["x-trace", trace], queryFn: () => api.xTrace(trace), enabled: open });
  return (
    <details className="sg-work" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="mono">How this was made</summary>
      {steps.data && <StepTimeline steps={steps.data} verdict="kept" />}
    </details>
  );
}
```

`DraftItem` follows the same frame: a `sg-head` with the story line (title, source host, age, link), `<XPostCard draft post={draftPost(me, text, draft.target ? asQuoted(draft.target) : null)}>` with `MediaSuggestion` as its child, the `sg-state` line and buttons from the table in section 3, a `details` with the other versions as `sg-option` rows, and ``<Work trace={`draft:${draft.id}`} />``. For `GET /api/x/trace/draft:{id}` the server returns the steps of the draft and of its story, in order.

### 7.6 `ui/src/x/Automation.tsx` (skeleton)

```tsx
type Filter = "all" | "sent" | "skipped" | "look";
const GROUP: Record<AutopilotStatus, Exclude<Filter, "all">> = {
  scheduling: "sent", scheduled: "sent", sending: "sent", sent: "sent", posted: "sent",
  skipped: "skipped", failed: "look", missing: "look", unverified: "look",
};
/** What the round that passed led to, for its chip. */
const VERDICT: Record<AutopilotStatus, string> = {
  scheduling: "scheduled", scheduled: "scheduled", sending: "sent", sent: "sent", posted: "sent",
  missing: "sent", unverified: "sent", failed: "passed", skipped: "passed",
};

/** Everything autopilot did or decided, each with its post and the work under it. */
export function Automation() {
  const feed = useQuery({ queryKey: ["autopilot-feed"], queryFn: api.autopilotFeed, refetchInterval: 30_000 });
  const me = useMe();
  const [filter, setFilter] = useState<Filter>("all");
  const items = feed.data ?? [];
  const of = (group: Filter) => (group === "all" ? items : items.filter((item) => GROUP[item.row.status] === group));

  return (
    <ScrollPage>
      <AutopilotTop /> {/* the two Channel switches, pause banners with Resume, the gate line, the reading line */}
      <SegmentedControl
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All", count: items.length },
          { value: "sent", label: "Sent", count: of("sent").length },
          { value: "skipped", label: "Skipped", count: of("skipped").length },
          { value: "look", label: "Needs a look", count: of("look").length },
        ]}
      />
      {feed.error && <p className="error">{feed.error.message}</p>}
      {feed.isLoading && <SkeletonList rows={2} height={260} />}
      <ul className="sg-list">
        {of(filter).map((item) => <AutomationRow key={item.row.id} item={item} me={me} />)}
      </ul>
      {feed.data && of(filter).length === 0 && <p className="quiet">{items.length === 0 ? "Nothing yet. The first pass runs a few minutes after the server starts." : "Nothing here."}</p>}
    </ScrollPage>
  );
}

function AutomationRow({ item, me }: { item: AutomationItem; me: XAuthor }) {
  const { row, target, steps } = item;
  const status = STATUS[row.status]; // moved from Activity.tsx
  const reply = row.mode === "reply";
  // His post as X will show it: a quote carries its target inside; a reply sits under it.
  const own = item.sent ?? (row.text ? draftPost(me, row.text, row.mode === "quote" && target ? asQuoted(target) : null) : null);

  return (
    <li className="sg-item">
      <div className="sg-head">
        <Chip tone={status.tone} title={status.title}>{status.label}</Chip>
        <span className="mono">
          {reply ? `reply to @${row.parent_handle ?? "someone"}` : row.mode} · {row.scheduled_for ? `for ${when(row.scheduled_for)}` : ago(row.acted_at)}
        </span>
        {row.actor === "you" && <Chip tone="outline" title="You pressed Send or Schedule here">you</Chip>}
        {row.post_id && (
          <a className={buttonClass({ size: "sm", variant: "ghost" })} href={`https://x.com/i/status/${row.post_id}`} target="_blank" rel="noreferrer">
            Open on X <ArrowUpRight aria-hidden="true" />
          </a>
        )}
      </div>
      {(target || own) && (
        <div className="xp-convo">
          {target && (reply || !own) && <XPostCard post={target} thread={reply && own !== null} />}
          {own && <XPostCard post={own} draft={item.sent === null} />}
        </div>
      )}
      <StepTimeline steps={steps} verdict={VERDICT[row.status]} />
      {row.status === "scheduled" && <ScheduledActions row={row} />} {/* Cancel on X, I deleted it: from Activity.tsx */}
    </li>
  );
}
```

## 8. Build order

**Session A, server.** Migration 0027. `store/xcard.rs` and `card` / `target` on the three list endpoints. `trace.rs`, the router stamp and fallbacks, the call sites of 5.3 with rounds. The interim gate with `hold_minutes`, `rested`, the calibration stub and `posts_gate`. `feed`, `trace`, `me`, `send`, `schedule`, `hold`, dismiss with a reason. Comma: `avatar`, `verified`.

**Session B, UI.** Types in `api.ts`. `XPostCard`, CSS, `models.ts`, `StepTimeline`. `Suggestions`, `ReplyItem`, `DraftItem`, `Automation`, `YourPosts`. Routes, tabs, redirects, status line, shell paths, phone. Deletions with `knip`.

B can start against the shapes in 5.4 before A is merged.

## 9. Acceptance

- `cargo check`, `npm run typecheck`, `npm run build` pass; `npx knip` reports nothing unused in `ui/src`.
- X Manager has four tabs: Suggestions, Automation, Your posts, Setup. Every old path redirects. The phone opens Suggestions.
- A fresh post with a video shows its first frame with the play mark and "Video · first frame"; one that quotes shows the quote box; a post with no avatar stored shows the first letter; a broken image leaves no broken-image icon.
- The card holds in both themes at 360 px and 1120 px wide: the name truncates before the handle, the time never wraps, four pictures make a 2 by 2 grid.
- An autopilot reply that went three rounds shows `Round 1 ✗ … · Round 2 ✗ … · Round 3 ✓ sent`; opening a failed round shows the options it wrote, the check that failed with its reason, and the model on each step.
- A reply where the first Gemini key was rate limited shows that as a small line and the key or provider that answered after it.
- A failed press shows a failed Action row with Comma's note and a Paused row, and the banner at the top has Resume.
- Every model step names its provider and model; a cached picture description says which model described it and when.
- A held-back target on Suggestions shows the options autopilot wrote and one plain reason, and `Send now` sends without opening X.
- A draft younger than 30 minutes says when it schedules itself; Hold stops it; with the posts channel off nothing schedules itself.
- With the calibration stub, the posts autopilot schedules at most one post a day and no check named `score`, `voice`, `grounding` or `risk` appears in a new log row.

## 10. Not checked

- Comma's selectors for the avatar and the verified mark, on the live page and in the tab-free HTML.
- What Relay returns in `provider` for a Claude model; `servedBy` strips a leading `claude:`.
- That `pbs.twimg.com` serves every picture without a referrer. If the server ever sets a content security policy, it must allow `img-src https://pbs.twimg.com`.
- Rounds repeat the thread read and the web search each time (`suggest_for_candidate` runs inside the loop). The timeline will show it; moving them above the loop saves X reads.
