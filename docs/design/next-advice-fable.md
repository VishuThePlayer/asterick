# What to build next in Asterick (Fable, 2026-12-13)

Design only. Read for this: `todo-viral-playbook.md`, `research/learning-from-x.md`, `todo-x-growth-voice.md`, `chat-test.md`, and the task, tool and follows code on main.

One caveat on every weight below: they multiply predicted probabilities, not counts, and X can change them. Use them to choose direction, not to do sums.

## 1. Growth techniques not used yet

Ranked by value for the effort.

| # | Technique | Value | Effort |
|---|---|---|---|
| 1 | Answer replies on his own posts in the first hour | High | 1 day |
| 2 | Mutuals: know who follows back, reply there first | High, grows with followers | 1 day |
| 3 | The send test (copy-link share, weight 20) | Medium | half a day, plus 1 day for a bench card |
| 4 | Outlier format library, rebuilt | Medium now, more with data | 1.5 days |
| 5 | Parker's hook check, as a label | Low | 2 hours |

**1. First-hour follow-up.** It is in three notes and was never built. A reply on his own original is the reply weight of 5, plus 15 when the replier is a mutual, and it lands inside the two-hour new-author lift.
- Build: a small loop reads the thread of each original of his that is under 2 hours old, every 15 minutes, inside the read budget (`x_read_timeline` already reads threads). Store the replies as posts with `reply_to_id`. On Today, "On X now" shows each unanswered reply with one drafted answer and Send. His tap only; this never goes on Auto.
- Files: `server/scheduler.rs` (new loop beside `own_posts_loop`), `store/authors.rs` (candidates from his own threads), `ui/src/x/LivePosts.tsx`.

**2. Mutuals.** The +15 is the only place the ranking pays for a relationship, and Asterick does not know who follows him.
- Data: `ALTER TABLE niche_authors ADD COLUMN follows_me INTEGER`. Fill it three ways: a switch per account in Setup (he has about 40 followers, so by hand is fine); a weekly Comma read of his followers page, if Comma can read it (if not, that is a Comma gap to fix); and a suggestion when someone has answered him twice.
- Use: `target_score` (`autopilot/mod.rs`) adds a fixed bonus for a mutual, and drafts under mutuals sort first in "Ready to send". Add a "Follow back?" prompt when an account he has replied to twice follows him.
- Skip: any arithmetic with 5 and 15. A flag and a sort are enough.

**3. The send test.** Nothing can measure copy-link shares from outside, so this is a design rule, not a metric.
- Build: one more field in the plan prompt: "send_to: the one kind of person who would forward this, and why (a number that settles an argument, a setting they can use today, a joke about their pain). If nobody, say so." The reviewer already marks shareability; give it the plan's answer.
- The format that gets forwarded is a reference: "GLM-4.7 on a 12 GB 5070 Ti: context, tok/s, load time" as one clean table picture. `shots.rs` and the `/shot/` page can render it from his real numbers. That is the bench card.

**4. The format library, rebuilt right.** What was wrong before: a second reader on his home feed, and an engine that wrote posts from other people's posts. Do neither.
- No new reads. Outliers come from `posts` and `metric_snapshots` already stored: 5 times the author's median over at least 8 posts and at least 2,000 views, niche accounts only (the `auto_reply` list), or Kalshi and news accounts will fill it.
- Formats only, enforced in code. One model call returns enums and numbers, never prose: shape (the five shapes, plus thread, before-and-after, screenshot with caption), hook type (Parker's seven), line count, length bucket, what the picture does (proof, demo, joke, none), what it ends on. Code rejects any field that is not in its enum. Words cannot get in because there is no text field. Reuse `remix_formats` (its `breakdown` JSON) and keep the post id only so he can open the original.
- Use: the planner gets counts, "shapes working in his niche these 14 days: number 5, larp 3", as a prior for its shape choice. Posts shows which shapes work for him, by rank, since samples are tiny.

**5. Parker's hook check.** The reviewer names the hook type from his seven, or "tension" (a hot take or a pose, which his list lacks), or "none". "None" caps hook at 5. A label, not a writer rule: the template was just removed and this must not bring one back.

**Also worth it, no code:** a pinned post with a demo. Every reply's payoff is a profile visit.

**Skip:** the remix engine, the home-feed reader, timing from his data (too little data), threads, week plans, encores, embeddings and trend z-scores, a voice fine-tune.

## 2. A brave idea engine

**Where ideas come from**, all without new X reads:
- outliers from the format library whose picture is a demo, or whose text says "built" or "open source";
- GitHub: repos created in the last 14 days, sorted by stars, in Rust, TypeScript and Python, through the `gh` CLI that `github.rs` already uses;
- Show HN through the free Algolia API (a small fetcher; the old one was cut with the news engine);
- his own parts: what Comma, Relay, Vider and a local model on a 5070 Ti make cheap to build.

**Scoring.** Code filters, then one Sonnet call ranks about 20 candidates and writes 3 pitches.
- Fit (0 to 3): Rust, React, local AI, a browser extension; reuses something he already has.
- Build time: an evening, a weekend, or longer. Longer is dropped.
- Post potential: is there a demo visible in 15 seconds, a number it will produce, a pose it allows ("I rebuilt this in a weekend, in Rust, on my own GPU")?
- Heat: stars a day or views against the author's median, and under 7 days old.

**The pitch card.** A title in plain words, the mechanism it borrows, "inspired by" with the link, a three-line scope for version 0, the twist that makes it his, build time, why now with the numbers, and the first post it would give him (shape and the fact it would produce). It is allowed to say "this is a copy-paste project; the twist is X", and one pitch a week may be a wild card outside his stack.

**His rules, as checks, not hopes:**
- the twist field is required; a pitch with none is dropped;
- the pitch names the mechanism, never the brand: its title may not contain the source's name;
- the card says "write your own: no fork-and-rename, none of their text, art or interface copy";
- a pitch to recreate one specific branded product whole is dropped at the ranking step.

**Where and how often.** Quality over volume: at most 3 pitches a week, made on Monday and Thursday. They are Kanban cards of type idea in Inbox (section 3); before the board exists, one line on Today.
- Accept: the card moves to Next, a `projects` row is created so the ship log reads its commits, and its first post is planned in `first_post` mode when the first commit lands.
- Reject, with a reason chip (too big, not my thing, seen it, boring): stored. Scoring uses plain counts, a tag rejected twice ranks lower, and the card says so. No learner loop.

Files: `engine/ideas.rs`, `store/ideas.rs`, one additive migration, `/api/ideas`. Two days.

## 3. A Kanban board for all of Asterick

**Do not extend `tasks`, and do not build a second queue.** A task is one machine attempt that lives for minutes (`queued`, `running`, `done`). A card is an intent that lives for days and has human states. Add a `cards` table on top, and link the two with the column that already exists: `tasks.owner = 'card:<id>'`.

- **Table `cards`:** id, type, title, body, column, position, made_by (me, ideas, autopilot, jobs, chat), ref (`story:12`, `candidate:…`, `job:…`, `idea:…`), needs (nothing, your pick, your send, your answer), result, created, updated.
- **Types:** idea, post, reply batch, code task, job application, note.
- **Columns:** Inbox (anyone adds), Next (he has said go), Doing, Needs you, Done (archived after 7 days).
- **Who moves cards:**
  - He can move anything.
  - Agents add to Inbox with a reason. They never promote to Next, except types he has allowed in Setup; reply batches and ship-log stories are already governed by their modes.
  - Agents take the top card of their type from Next, one at a time each: the X agent (post, reply batch), the job engine (application), the code agent (code task).
  - Anything outward-facing stops in Needs you. The board never sends. Send, Schedule and Apply stay behind the gates that exist: the autopilot modes and caps, the one `Hands` trait, the job engine's own approvals. A card cannot widen them.
- **Mapping to what exists:**
  - A story waiting for his pick is a post card in Needs you; scheduled is Doing; posted is Done with its views.
  - Reply drafts waiting are one "reply batch (3)" card, not three cards.
  - Job engine (8787): Asterick reads `/v1/queue` and `/v1/interactions` and mirrors them as cards that open Job Manager. No second store in Node.
- **Minimum first version (2 days):** the table, CRUD routes, the board with drag and "Add card", and three read-only mirrors (story to pick, reply batch, job needs-you). Cards he adds by hand do nothing by themselves yet. No dispatcher.
- **Then:** idea cards from section 2; a dispatcher for post and reply cards (it only queues the tasks that exist); code cards (section 4).

## 4. General chat as the overall assistant

Today it cannot work: `Purpose::Chat` is private by rule, private means GLM only, and GLM is down. The owner's correction: cloud is fine, and he never asked for everything to be private. So chat is cloud by default, and private is an option.

**The minimal change that makes chat work on cloud models.** Three small edits, following the pattern `posts_to_cloud` and `learning_to_cloud` already use:
- `providers/config.rs:211` (`PrivacyConfig`): add `chat_to_cloud: bool`, default true.
- `model/mod.rs:134` (`may_leave`): add `|| (privacy.chat_to_cloud && self == Self::Chat)`. The start-up check that raises `PrivateOnCloud` (`config.rs:404`) then accepts a cloud step for chat.
- `asterick.toml`: `[providers.privacy] chat_to_cloud = true` and `chat = ["relay:claude:sonnet", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", "gemini:gemini-3.1-flash-lite", "glm"]`.

That alone fixes "chat is dead when GLM is down". It is half a day with the tests (`chat_may_use_the_cloud_when_he_allows_it`, and the existing `PrivateOnCloud` tests kept for `chat_to_cloud = false`).

**Private, as a per-chat option.** A lock in the composer: "Private: local model only". Off by default.
- `ALTER TABLE sessions ADD COLUMN private INTEGER NOT NULL DEFAULT 0`, plus the last model and thinking level.
- A private chat runs as a new `Purpose::PrivateChat`, which has no exception in `may_leave` and whose route is `["glm"]`. The same start-up check that blocks chat today then guards it, so a private chat cannot reach a cloud model through a config mistake. `agent.rs:129` picks the purpose from the session.
- A private chat never falls back to the cloud. If GLM is not running it says so and offers "Start GLM" or "Continue as a normal chat"; the second asks before sending the earlier messages out.
- Turning the lock on mid-chat is always allowed and applies from the next message.

**What still never leaves, in any chat.** This is security, not privacy: API keys, tokens, passwords and OTPs (the existing secret filter), and anything on the never-mention list. A message that trips either is answered by GLM, or refused with the reason when GLM is down.

**The picker.** In the composer, with a thinking level (off, low, high) per message. The default is **Auto**: Sonnet while the chat budget lasts, then Nemotron, then Flash-Lite, then GLM if it is running. The reply's footer says which model answered. Picking a model pins it; if it fails he gets the error and the picker, not a silent swap.

| Model | For | Cap |
|---|---|---|
| Auto (default) | Everything | As below |
| Claude Sonnet (Relay) | The best with tools, and coding | `chat_claude_per_day = 20` of Relay's 60, so chat cannot starve posts and replies |
| Claude Opus (Relay) | Hard questions, picked by hand | Counts against the same 20 |
| Gemini web Neon or Hydrogen | Long thinking for free | 20 an hour, 40 a day, 30 to 70 seconds, answers only (no tools) |
| Nemotron (OpenRouter) | Free fallback | 45 a day |
| Gemini 3.1 Flash-Lite (API) | Fast and plentiful, weaker | 500 a day |
| GLM, local | Private chats; the last fallback | The GPU; says "not running" instead of disabling the box |
| Skip | Gemini 3.5 Flash API (20 a day) and gpt-oss (worst in the bake-off) | |

Raise the output limit and continue on length. Replace the X-only system prompt with a general one.

**Tools.**
- Read-only, now: post stats, drafts, the autopilot log and state, fresh posts, cards, projects, the job tracker and runs.
- Writes that land in Needs you: `save_draft`, a reply draft for a pasted link, `card_add`, a job added to the queue. Each shows as a chip he approves.
- Never from chat: send, post, schedule, apply, change a mode or a limit. Stop everything is allowed, since it only reduces risk.
- Coding, in two steps:
  - `repo_read` (list, search, read) inside allowed roots, never `.env`, a key file or a database file. Enough for "how does X work" and for code written in the reply.
  - Changes are a **code task**: a card that runs Claude Code headless, through Relay, in its own git worktree and branch, with an allow-list of commands (`cargo check`, `test`, `clippy`, `npm run typecheck`, `build`), a timeout, and the API keys removed from its environment. It returns a diff and the test output. He reads the diff and commits. It never merges to main and never pushes. Do not build a coding loop on GLM; he already has a better one.
- Text that tools bring in from the web or X is untrusted: it can never approve a write.

**Build first:** the three-line cloud change (half a day, and chat works again). Then the picker with Auto and thinking, the private lock, the output fix and the new prompt, then the read-only tools. Two more days.

## Roadmap: the next five builds

| # | Build | Effort |
|---|---|---|
| 1 | Chat on cloud models: `chat_to_cloud`, the `may_leave` line, the route. Chat is dead today | half a day |
| 2 | First-hour follow-up, with the mutual flag and sort | 2 days |
| 3 | Chat as the assistant: picker with Auto and thinking, the private lock, output fix, new prompt, read-only Asterick tools | 2 days |
| 4 | Kanban, first version: `cards`, the board, three mirrors | 2 days |
| 5 | Idea engine, pitching into the board | 2 days |

After those: the format library on enums with the send test and the hook label (2 days), code tasks in a worktree (3 days), then the dispatcher.

One condition on all of it: the pipeline retest (`opus-pipeline-fixes.md`, P7) should pass first. If build-in-public still produces no draft, the idea engine and the format library feed a writer that cannot use them.
