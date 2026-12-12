# Queue audit and post verification (Fable)

Design only. Tokens, type, status language and motion come from `ui-spec.md`; nothing here adds a new token.

The complaint: "fix this area. Even if I post, it should verify and then remove."

Facts this design rests on, checked on this laptop on 2026-12-11 against the live server (`http://127.0.0.1:8790`), the live database through its API, and two read-only reads of the user's profile through Comma:

- The Queue holds 41 open drafts: 37 proposed, 4 approved. They group into 27 stories (14 with one version, 12 with two, 1 with three).
- **All 4 approved drafts are already on X, and already in the `posts` table.** Nothing links them, so they sit in the Queue as "Approved" with a Post button:

  | Draft | Post id | Token similarity | Note |
  |---|---|---|---|
  | 45 (the one in the screenshot) | 2131038395342409907 | 1.00 | posted 53 min after the draft was written |
  | 34 | 2130873340466532663 | 1.00 | |
  | 2 | 2130729050868203679 | 1.00 | |
  | 22 | 2130751454541681059 | 0.98 | the user added `source: arstechnica.com/security/2026/…` in the X composer |

- The best score of any of the 37 proposed drafts against any of the 43 stored posts is 0.26. True matches are at 0.98 or above. The matching rule in part 2 was run on this data.
- **An approved draft cannot be removed by any action in the UI.** `reject_draft` requires status `proposed` (`store/drafts.rs`), the approved card shows only Post, and ← calls reject, which fails; the card comes back on the next reload.
- "Approved" does not mean what it says. `→` only opens the Post / Reply / Quote choice in local state. The approve call is made by `usePublish` at the moment Post is pressed. So in practice `approved` already means "sent to the X composer, outcome unknown".
- The tab-free read works: `x_read_timeline` with `scrolls: 1` on `https://x.com/vishubissa1` answered in 1.0 s, `via: "html"`, 4 posts, followers included. Draft 45's post was the second of the four.
- The same read on `/with_replies` returned 8 articles: four pairs of someone else's post followed by the user's reply to it. **The user's replies are not flagged `is_reply`** in that layout. Three of them are stored in `posts` with `is_reply = 0`, so "views on your last post" in the strip is currently reporting a reply.
- Comma spaces every X read 30 s apart, the fast path included: the second read waited 30.0 s, the third 17.7 s. `BridgeClient` adds its own 32 s spacing across all its clones.
- When the fast path fails, Comma falls back to the tab reader on its own. A verifier that calls it four times could open or move a tab four times.
- No migration has to touch a `CHECK`: `drafts.status` already allows `posted`, `draft_events.kind` already allows `posted`, and `drafts.post_id` already exists. All three are unused.

Not checked: what the fast path returns when the browser is signed out of X (the code reports `login wall` or `redirected to a login page`), and how X's server HTML shows a post longer than 280 characters. Build step 3 checks both.

The live render used for the audit is `queue-audit-2026-12-11.png` in this folder.

## 1. Audit of the Queue screen

In priority order. Each item says what is wrong and what to do.

### P0: things that are broken

**1. Post never finishes.** Post opens `x.com/intent/post` and that is the end of it. The draft stays `approved`, the story stays "Story 1 of 27", and the Post button stays armed, so a second press would post a duplicate. Four stories are in this state today.
Fix: part 2.

**2. An approved draft is stuck.** It cannot be discarded, edited or un-approved (see the facts above). ← and "discard all" appear to work, then the card returns.
Fix: `reject_draft` accepts `approved` as well as `proposed`. The approved card keeps Discard and Edit. An approved draft whose text is edited is sent with the new text and logged as `edited`.

**3. The "Revised:" line repeats the draft.** The card ends "this is math" and the next line reads "Revised: this is math" behind an accent bar. It looks like a second version, and it is unclear which one Post sends. It is the reviewer's `fix` field (`review_note`), which the card shows whenever the fix was not applied. The reviewer was asked for an instruction and often answers with replacement text: 11 of the 23 notes in the Queue start with "Revised:", and in several the replacement is already in the draft.
Fix, three small parts:
- Server (`pipeline::keep`): store no note when the fix, with a leading "Revised:" removed, is already contained in the draft text after normalizing.
- Card: label what remains "Reviewer suggests" in `--text-3` with no accent bar. Accent is for the one thing to press.
- Card: when the note is replacement text (it starts with "Revised:"), add a small "Use this" button that puts it in the editor. A suggestion the user cannot act on is noise.

**4. Edits are lost.** The edited text lives in `DraftCard` state. Pressing `N`, opening another tab or reloading throws it away, with no warning.
Fix: keep unsaved edits in `localStorage` by draft id, show an "Edited" chip, and clear the entry on approve or discard. No schema change, and the `edited` event still records the engine's original.

### P1: things that mislead

**5. "41 drafts waiting" beside "Story 1 of 27".** The strip, the tab badge and the sidebar badge count drafts. The screen steps through stories. Neither number is the work left, and both include the 4 that are already posted.
Fix: count stories that need a decision. The strip reads "23 stories to review"; the badges show the same number, plus any post that needs the user (part 2). While the list loads, show "–", not "0 drafts waiting" (the live page shows 0 for the first second).

**6. Sibling versions outlive the decision.** After one version is approved, the other two keep their Approve buttons, dimmed to 60%. Nothing says the story is settled.
Fix: once a version is sent to X, the others collapse to one line, "2 other versions", which expands on click. When the post is confirmed they are archived (part 2).

**7. The shortcut bar promises what the keys do not do.** "→ approve" opens a choice and approves nothing; there is no key for Post, so the keyboard flow ends in Tab, Tab, Enter. On an approved card → only makes a Cancel button appear. The swipe label says "POST" and also only opens the choice. `N` wraps around silently and has no way back.
Fix:
- `→` opens the choice with Post focused; `Enter` or a second `→` sends it. `R` and `Q` send Reply and Quote when the source is an X post.
- `N` and `P` (or `Shift+N`) step forward and back. At the last story `N` shows the end state, not story 1.
- The bar shows only what applies to the focused card, four items at most, and sits directly under the cards. `?` keeps the full list.

**8. The story order ignores what matters.** Stories sort by the newest draft's time. An already-posted story is first; a 6.6 one-liner is second.
Fix: stories that need the user for a post come first (part 2), then undecided stories by best score, with age as the tie-break.

**9. Drafts vanish without a word.** The engine loop expires proposed drafts at 48 h on the server, so they drop out of `/api/drafts` before the UI's own 48 h "Stale" fold can show them. The oldest draft here is 45 h old; in three hours it disappears. Approved drafts never expire, which is how four of them piled up.
Fix: the card shows "expires in 3 h" in `--text-3` during its last 6 hours. Remove the client-side stale fold, or move the server expiry to 72 h so the fold has a day to work. Pick one clock.

### P2: polish

**10. The headline is printed twice.** The story header and the card's "From" line show the same title 50 px apart.
Fix: in the Queue, drop the title from the "From" line and move "Link for first reply" up to the story header. Keep the full line in the Stream panel, where there is no header.

**11. Density.** One story fills a third of a 1000 px window and the rest is empty, while 27 stories wait behind `N`. There is no way to see what is coming or to jump.
Fix: under the cards, an "Up next" list of the next five stories, one line each (title, best score, version count), clickable. It uses the empty space and makes "1 of 27" something the user can scan.

**12. Chips with no meaning given.** "discovery" and "take" are format names. "8.4" has no scale.
Fix: a `title` on each: "Format: discovery" and "Reviewer score, 0 to 10".

**13. The composer can fail to open, silently.** `window.open` runs after two awaited requests, and `noopener` makes it return null in every case, so a blocked popup cannot be detected.
Fix: the posting row (part 2) always carries an "Open composer" link, which is a real `<a>`.

**14. The empty state stops at "No drafts waiting."** It does not say whether the engine is running, when the next draft is due, or that posts are being checked. The sidebar showed the model as down during this audit; "Draft next story" would have failed with no hint here.
Fix: "Nothing to decide." Then one line of state: "1 post being checked on X", "Next draft in about 40 min", or "The model is offline". The button stays.

**15. Own replies are stored as posts.** See the facts. This is outside the Queue, but the verifier in part 2 depends on it and the strip reports the wrong "last post".
Fix: build step 2.

## 2. Post verification

### The shape of it

A post has two separate facts: what the user decided, and what happened on X. `drafts.status` keeps the decision (`proposed`, `approved`, `rejected`, `posted`). A new table, `post_attempts`, records each press of Post and what the checks found. The API derives one `stage` from the two, and the UI shows that.

| Stage | Stored as | Meaning |
|---|---|---|
| `proposed` | status `proposed` | waiting for a decision |
| `approved` | status `approved`, no open attempt | approved, not sent (rare: only after "I didn't post it") |
| `posting` | status `approved`, attempt `watching` | sent to the composer; Asterick is checking X |
| `unseen` | status `approved`, attempt `unseen` | checks ran out: "Not seen on X yet" |
| `posted` | status `posted`, `post_id` set (or null when marked by hand) | confirmed |

The state the brief asks to be named is **`posting`**. Its label in the UI is "Checking X…".

Why a table and not two more status values: adding values to `drafts.status` means rebuilding the table to change its `CHECK`, with `draft_events` pointing at it and foreign keys on. The attempt also has its own data (mode, target, what was sent, check count, next check, last error), it must survive a restart, and Post can be pressed twice.

### Migration `0014_post_attempts.sql`

```sql
-- One row per press of Post. A draft has at most one open attempt.
CREATE TABLE post_attempts (
    id            INTEGER PRIMARY KEY,
    draft_id      INTEGER NOT NULL REFERENCES drafts (id),
    mode          TEXT    NOT NULL CHECK (mode IN ('post', 'reply', 'quote')),
    target_id     TEXT,              -- the X status replied to or quoted
    text          TEXT    NOT NULL,  -- exactly what the intent carried
    started_at    TEXT    NOT NULL,
    state         TEXT    NOT NULL CHECK (state IN ('watching', 'unseen', 'matched', 'manual', 'cancelled')),
    checks        INTEGER NOT NULL DEFAULT 0,
    next_check_at TEXT,              -- null once the schedule is used up
    last_check_at TEXT,
    last_error    TEXT,              -- 'signed_out' | 'bridge_down' | 'no_fast_path' | 'busy'
    candidate_id  TEXT REFERENCES posts (id),  -- a possible match waiting for a yes or no
    post_id       TEXT REFERENCES posts (id),
    similarity    REAL,
    finished_at   TEXT
);
CREATE UNIQUE INDEX post_attempts_open ON post_attempts (draft_id) WHERE state IN ('watching', 'unseen');

ALTER TABLE drafts ADD COLUMN posted_at TEXT;
-- Why a draft left the queue without a decision. 0011's expiry becomes 'stale'.
ALTER TABLE drafts ADD COLUMN closed_reason TEXT;
UPDATE drafts SET closed_reason = 'stale' WHERE expired_at IS NOT NULL;
-- One post confirms one draft.
CREATE UNIQUE INDEX drafts_post ON drafts (post_id) WHERE post_id IS NOT NULL;
```

`posts` gains nothing: `reply_to_id` and `quoted_id` are already there.

### After Post is pressed

`POST /api/drafts/{id}/publish` does what it does now and also, in one transaction, cancels any open attempt for the draft and inserts a new one in `watching` with `next_check_at = started_at + 20 s`. It returns the intent URL and the attempt.

One background task, `scheduler::verify_loop`, owns all checking. It wakes every 5 s, or at once when poked by a route, and does this:

1. Load open attempts. If none is due, sleep.
2. **Look in the database first.** Run the matcher over own posts already stored. The 6 h loop or a manual refresh may have recorded the post; this costs nothing and needs no browser.
3. If attempts are still due, read X once for all of them: the profile page when any due attempt is a post or quote, `/with_replies` when any is a reply. Each read is `x_read_timeline` with `scrolls: 1` and the new `fast_only: true`, through the existing `asterick-auto` bridge client.
4. Pass the timeline to `record_timeline`, as every profile read does today. That stores the post and its first metric snapshot.
5. Run the matcher again. Apply matches. For the rest, add one to `checks` and set the next time.

Schedule, measured from `started_at`: **+20 s, +60 s, +3 min, +10 min**. After the fourth miss the attempt becomes `unseen`. Every gap is longer than the 32 s read spacing, so the verifier never queues behind itself.

Two things shorten the wait:
- When the Asterick tab regains focus and a draft is `posting`, the UI calls `POST /api/drafts/{id}/verify`. The user has usually just come back from the composer, so this check is the one most likely to hit.
- Any other own-profile read confirms open attempts too, because the matcher runs after every `record_timeline` of the user's own pages.

`unseen` is not the end. For 48 h after `started_at` the 6 h loop's deep read can still confirm the attempt. After 48 h it stays `unseen` until the user decides.

### Matching rule

Implemented as a pure function in `crates/core/src/xlab/verify.rs`, with no new crate.

**Tokens.** Lowercase; curly quotes to straight; drop anything that is a link (`http…`, a `t.co/…` link, or a bare `host.tld/path` such as `arstechnica.com/security/2026/…`); drop `…`; split on anything that is not a letter, a digit or one of `$ % # @ '`. Whitespace, line breaks, emoji and punctuation therefore never count.

**Scores**, for draft tokens `a` and post tokens `b`, with `L` the length of their longest common subsequence:
- `sim = 2L / (|a| + |b|)`: overall likeness.
- `kept = L / |a|`: how much of the draft is in the post.
- `shown = L / |b|`: how much of the post comes from the draft.

**Candidates.** Posts by the user's handle (case-insensitive) that are not reposts, are not linked to another draft, and were created at or after `started_at − 2 min`. Post times come from the status id, so they are exact; the two minutes cover clock drift.

**Structure**, for replies and quotes:
- Quote: the candidate's `quoted_id` equals the attempt's `target_id`.
- Reply: the candidate's `reply_to_id` equals `target_id`. On `/with_replies` the parent is the article directly above the reply, so build step 2 sets `reply_to_id` from that adjacency and stops depending on `is_reply`.

**Decision**, on the best candidate:

| Result | Condition |
|---|---|
| Confirmed | `sim ≥ 0.80` |
| Confirmed | `kept ≥ 0.90` and the draft has 5 or more tokens: the user added to it in the composer |
| Confirmed | `shown ≥ 0.90` and the post has 8 or more tokens: X cut a long post short, or the user trimmed the end |
| Confirmed | the structure matches and `sim ≥ 0.50`: a reply or quote to the right post, heavily edited |
| Possible | `0.50 ≤ sim < 0.80` with no structure match. The attempt keeps its state and stores `candidate_id`; the UI asks |
| No match | anything else |

Two guards:
- The best candidate must beat the second best by 0.15 or more, or the result drops to Possible.
- A draft of fewer than 4 tokens is confirmed only on equal token lists, or on a structure match.

On today's data: the four real pairs score 1.00, 1.00, 1.00 and 0.98; the best wrong pair scores 0.26; the second-best candidate for each real pair scores 0.16 or less.

### On a match

One transaction, in `Store::confirm_post(attempt, post_id, similarity)`:

1. Attempt: `state = 'matched'`, `post_id`, `similarity`, `finished_at`.
2. Draft: `status = 'posted'`, `post_id`, `posted_at` set to the post's `created_at`.
3. Event: `draft_events` row of kind `posted`, with `original_text` the text Asterick sent and `final_text` the text on X when its tokens differ, else null. A composer edit is then visible to learning as a before and after.
4. Siblings: every other open draft of the same story with no open attempt of its own gets `expired_at = now` and `closed_reason = 'sibling_posted'`. No event is written for them.
5. Reply suggestions are untouched; they have their own link.

After the transaction: add a `performance` feed item for the post, and send a `drafts` notice on `/api/events` so every open screen reloads drafts, posts and the feed.

**Metric tracking starts with the read that found the post**, since `record_timeline` stored a snapshot taken seconds after posting. To give the curve its early points, the verifier makes two more tab-free reads at +30 min and +2 h, then leaves the post to the 6 h loop. Each costs about a second and no tab.

**Siblings are archived, not rejected.** This matters for learning in three ways:
- A `rejected` event is fed to the writer as "Drafts he rejected (avoid this)" and to the review job as evidence for style rules (`store/learning.rs`). The user never judged the siblings. He chose one, and a story takes one post.
- Most stories have two or three versions, so each post would add one or two false rejections with no reason attached. The writer is shown only the 2 most recent rejections (`REJECTED_EXAMPLES`), so a single post would replace both with drafts he never judged. They could also promote a rule from choices that were never made (`PROMOTE_AT` is 3).
- Migration 0011 already set the precedent: expiry "says nothing about the user's taste, so it is not a draft event". Archiving for a posted sibling is the same kind of exit.

An explicit ← on a sibling is still a rejection and is still logged. Archived siblings can be brought back for 24 h ("Restore other versions"), which clears `expired_at` and `closed_reason`.

Two changes on the learning side so the new event is used well:
- The approved-examples query takes `approved`, `edited` and `posted` rows, so a posted draft would appear twice. Take one row per draft, the latest.
- `prompts/learn.md` lists the decision kinds; add "posted, with the text as it went out".

### API

| Route | Change |
|---|---|
| `GET /api/drafts` | Each draft gains `stage` and `publish`: `{ mode, started_at, checks, next_check_at, last_error, candidate: { id, text, url } \| null, post_url \| null }`, or null. Returns open drafts plus drafts posted in the last 24 h. |
| `POST /api/drafts/{id}/publish` | Also opens the attempt. Response gains `attempt`. Pressing again replaces the open attempt and restarts the schedule. |
| `POST /api/drafts/{id}/verify` | "Check again". Pokes the loop and returns the draft. If an X read ran in the last 32 s it does not start another; it returns `next_check_at`. On an `unseen` attempt it grants one more check. On an approved draft with no attempt it opens one with `started_at = approved_at` (the backfill case). `?dry_run=true` returns the decision and writes nothing. |
| `GET /api/drafts/verify/preview` | The matcher over stored posts for every approved draft: `[{ draft_id, post_id, sim, kept, shown, result }]`. No network, no writes. |
| `POST /api/drafts/{id}/posted` | "Mark as posted". Body `{ url? }` or `{ post_id? }`. With a link or id, the draft is tied to that post (and the post is fetched on the next read if unknown). Without, `status = 'posted'`, `post_id` null, attempt `manual`. Writes the `posted` event with `reason = 'manual'` and archives siblings. Also the answer "Yes" to a possible match. |
| `POST /api/drafts/{id}/not-posted` | "I didn't post it". Attempt `cancelled`; the draft is `approved` again and back in the queue. Also the answer "No" to a possible match, which then stops offering that post. |
| `POST /api/drafts/{id}/restore-siblings` | Un-archives the story's other versions. |
| `POST /api/drafts/{id}/reject` | Now also accepts `approved`. Refused while an attempt is `watching`. |
| `GET /api/events` | New event `{ "type": "drafts" }` on any attempt or draft change. |

The UI reloads drafts on the `drafts` event. As a fallback it refetches every 5 s while any draft is `posting`.

### Concurrency

- **One reader.** All checks run in `verify_loop`, never in a request handler. Routes only poke it. Two presses of "Check again" make one read.
- **One read serves every open attempt.** Five drafts in `posting` cost the same as one.
- **Shared spacing.** The verifier uses the `asterick-auto` client, whose `last_x_read` lock is shared with the 6 h loop, news ingest and reply suggestions. A check that falls behind the 6 h loop's two tab reads waits about 80 s at worst. Its slot times are "not before" times; a late check is not skipped.
- **The 6 h loop helps.** After its `record_timeline` it runs the same matcher. When the verifier gets its turn it first repeats step 2, finds the attempt already matched, and makes no read.
- **No double confirm.** `confirm_post` updates the attempt `WHERE state IN ('watching', 'unseen')` and stops if no row changed. The unique index on `drafts.post_id` stops two drafts claiming one post.
- **Comma's queue limit.** Comma refuses a read when three are already waiting. The verifier treats that as `busy`: the check is not counted and is retried 40 s later.
- **Restart.** Attempts are rows. On start the loop picks up anything due, including checks whose time passed while the server was down.

### What the UI shows

Posts in flight leave the story flow. They sit in an "On X" strip at the top of the Queue, one row each, using the status language in `ui-spec.md` §2 (Status).

| Stage | Row | Actions |
|---|---|---|
| `posting` | Pulsing info dot · "Checking X…" · first line of the text · "next check in 40 s" | Check now · Open composer |
| `posting`, possible match | Attention dot · "Is this your post?" · the candidate's text and age | Yes, that's it · No |
| `unseen` | Solid attention dot on an attention-soft row · "Not seen on X yet" · the reason, if there is one | Check again · Mark as posted · Open composer · I didn't post it |
| `posted` (until the next navigation, or 10 s) | Accent check · "Posted · 2 other versions archived" | View on X · Restore versions |

Rules:
- While a draft is `posting`, its story is out of "Story n of N" and out of the counts. The user is done with it unless Asterick says otherwise.
- `unseen` and possible-match rows count in the Queue badge, because they need the user.
- If the user is on another tab when a post is confirmed, a toast says "Posted: <first line>" with View on X.
- "Mark as posted" opens a small popover with one optional field, "Paste the post link", and a Done button. Without the link the draft is closed but has no metrics.
- "I didn't post it" returns the card to the story flow as `approved`, with Post, Edit and Discard.
- The "Approved" chip is removed from the footer. Stages say more.
- On the phone the rows stack their actions under the text; nothing depends on hover.

### Failure cases

| Case | What the verifier sees | What happens |
|---|---|---|
| Signed out of X in the browser | `fast_only` read fails with `login wall` or `redirected to a login page` | `last_error = 'signed_out'`. After two in a row the attempt goes to `unseen` early. Row: "Asterick can't read X. Sign in to X in your browser, then check again." No tab is opened. |
| Comma or the job engine is off | Transport error, or the bridge dot is red | `last_error = 'bridge_down'`. The check is not counted; retried each minute for 10 min, then `unseen`: "The browser bridge is off." |
| Fast path missing: X changed its HTML, or an older Comma | `fast_only` read fails with `no posts in the page HTML` or `error page`; or the reply says `via: "page"`, which means Comma ignored `fast_only` | `last_error = 'no_fast_path'`. The schedule shrinks to two tab reads, at +3 min and +10 min, in the `asterick-auto` tab. Never more than two tab reads per attempt. |
| The user never pressed Post on X | Four clean reads, no match | `unseen`. "Open composer" and "I didn't post it" are the useful actions. |
| The user rewrote most of it | `sim` between 0.50 and 0.80 | Possible match; the row asks. Below 0.50 there is nothing to offer, so `unseen` and "Mark as posted" with the link. |
| A long post that X cuts short | The post's tokens are a prefix of the draft's | Confirmed by `shown ≥ 0.90`. Drafts are capped at 280 characters, so this needs the user to have lengthened it in the composer. |
| X shortened a link | `host.tld/path…` or `t.co/…` in the post text | Link tokens are dropped on both sides. Draft 22 is the live example: 0.98. |
| More than four newer posts pushed it off the first page | Not in the fast read | The 6 h loop's deep read confirms it later; `unseen` attempts stay open to matching for 48 h. |
| Post pressed twice | A second attempt for the draft | It replaces the first. If both went out, the first post found is linked and the other stays an ordinary post. |
| Two drafts with the same text | Two attempts, one post | The older attempt takes it; the unique index refuses the second. |
| The post was deleted after confirming | Nothing | The draft stays `posted`. Out of scope. |

## 3. Build list

Each step ends with a check the parent can run. Steps 1 to 4 change no UI.

**1. Matcher.** `xlab/verify.rs`: tokens, the three scores, the decision table, the two guards. Pure functions.
- Accept: unit tests pass for these fixtures: identical text; draft 22 against its post with the appended `source: arstechnica.com/security/2026/…` (confirmed, `sim ≥ 0.95`); the same text with different line breaks and curly quotes (confirmed); a post that is the first 60% of the draft's tokens (`sim` is 0.75; confirmed through `shown`); a 3-token draft against a 3-token post that differs by one word (no match); two candidates within 0.15 (possible); a quote with `sim = 0.55` and the right `quoted_id` (confirmed).

**2. Reply links from adjacency.** `Timeline` keeps the `page` it was read from. On a `/with_replies` page, `link_replies` treats an own post directly under another author's post as a reply to it, whatever `is_reply` says, and sets `is_reply = 1` on the stored row.
- Accept: a test with the eight-article page read today (four pairs) links all four replies to their parents. After one refresh on the live server, the three newest rows in `/api/me/posts` have `is_reply: true` and the strip's "last post" is the 10:26 quote post.

**3. Comma `fast_only`.** In `comma/lib/tools.ts`, when `fast_only` is true and the fast path returns null, answer `{ ok: false, text: "fast path unavailable: <reason>" }` and do not touch a tab.
- Accept: `x-html.test.ts` gains a case for it. By hand: with `fast_only: true` on the user's profile, the reply is `via: "html"` in about a second. Signed out in a spare browser profile, the reply is the error text and no tab opens; note the exact reason string and how a post over 280 characters appears, and correct the two "not checked" lines at the top of this document.

**4. Storage and the loop.** Migration 0014; `Store::open_attempt`, `due_attempts`, `confirm_post`, `mark_posted`, `cancel_attempt`, `restore_siblings`; `reject_draft` accepts `approved`; `scheduler::verify_loop`; the matcher run after own-profile `record_timeline` calls; the routes in the API table; the `drafts` event.
- Accept: store tests: a confirmed attempt sets `posted`, `post_id` and `posted_at`, writes exactly one `posted` event, archives two proposed siblings with `closed_reason = 'sibling_posted'`, and writes no `rejected` event; a second `confirm_post` for the same attempt changes nothing; a second draft cannot claim the same post; an approved draft can be rejected. Loop test with a mocked bridge and paused time: reads happen at +20 s, +60 s, +3 min and +10 min, then the state is `unseen`; a `signed_out` error twice in a row ends early; a `busy` reply is not counted.
- Accept, live and read-only: the dry run below.

**5. Learning.** One approved example per draft; `learn.md` names `posted`.
- Accept: a test where a draft has `approved` then `posted` events yields one example line, with the posted text.

**6. Queue UI, verification.** `stage` and `publish` in `api.ts`; the "On X" strip with its four rows; check on tab focus; the toast; the popover for "Mark as posted"; counts by story; `usePublish` no longer opens a second composer for a draft that is `posting`.
- Accept: with the server's state forced to each stage in turn, a headless screenshot of `/x/queue` shows the matching row and actions from the table in part 2. The tab badge equals stories to review plus rows that need the user.

**7. Queue UI, audit fixes.** Items 3, 4 and 6 to 14 from part 1, in that order.
- Accept: story 1 no longer shows a line that repeats the draft; an edit survives `N` and a reload; `→ Enter` posts from the keyboard with no Tab; `N` at the last story does not wrap; the headline appears once.

### The live test, without posting anything

Nothing here writes to X. Steps A and B write nothing at all.

**A. Preview against stored posts.** `GET /api/drafts/verify/preview`.
Expect exactly four confirmed rows and nothing else: 45 → 2131038395342409907, 34 → 2130873340466532663, 2 → 2130729050868203679 (each `sim` 1.00) and 22 → 2130751454541681059 (`sim` about 0.98). No proposed draft appears.

**B. One real read, dry.** `POST /api/drafts/45/verify?dry_run=true`.
Expect an answer within about 2 s (up to 32 s if another X read has just run), `result: "confirmed"`, the same post id, and the read reported as `via: "html"`. `GET /api/drafts` is unchanged afterwards. Draft 45's post is on the first profile page today; if the user posts four more originals first, use the preview result as the pass.

**C. The backfill, which is the fix the user asked for.** `POST /api/drafts/45/verify`, then the same for 34, 22 and 2.
Expect, for 45: `stage: "posted"`, `post_id` 2131038395342409907; one new `posted` event; the story "GitHub Sponsors took a $1k fee on a $1k donation" gone from the Queue; its 7.4 and 6.9 versions archived with no `rejected` event; open drafts down from 41 to 38 and stories from 27 to 26. After all four, the Queue starts at a story that still needs a decision. This step changes real data, in the way the feature is meant to; do it after the user agrees (decision 2).

**Why not seed a fake draft on the live database:** creating and approving a draft whose text copies an existing post writes an `approved` event, and removing it afterwards writes a `rejected` one. Both would be read by learning as the user's taste. If a seeded test is wanted, run it against a copy: copy `data/asterick.sqlite` to a temp folder, start a second server on another port with that file and `refresh_every_minutes = 0`, create a draft with the text of post 2130947587436147051, approve it, and call `verify` with `?since=2026-12-10T00:00:00Z` (a test-only parameter that moves the candidate window back). Expect `confirmed` against that post.

## Decisions for the user

1. **Other versions of a posted story:** archive them automatically when the post is confirmed (recommended, with Restore for 24 h), or leave them in the Queue until dismissed by hand.
2. **Backfill:** confirm the four approved drafts that are already on X as soon as the verifier lands (recommended; step C), or leave history alone and verify new posts only.
3. **When the tab-free read fails:** allow at most two background tab reads per post (recommended; the same tab the 6 h loop uses), or never open a tab and go straight to "Not seen on X yet".
