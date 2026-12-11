# Trend engine: learning from other people's posts

Status: design, revised 2026-12-11 after review. No code has been changed. Research behind it: `docs/design/research/learning-from-x.md`.

The ask: Asterick should learn from top and trending posts by other people, know more the more it reads, and draft posts and media that can trend for @vishubissa1 (28 followers, dev and AI takes, memes).

## Summary of the decisions

The first version of this design built a statistics pipeline. The review showed that at 28 followers and about 2 posts a day none of those statistics can be told from chance. This version builds the parts that act directly on reach, and makes "learning from others" something you read and decide on, until there is enough data to automate it.

| Question | Decision |
|---|---|
| What gets built first | Prompt changes for the 2026 ranker, reply-first, and quoting or replying to fresh fast-moving posts |
| What is read | 5 accounts you pin, through the existing tab-free read, every 90 minutes inside your active hours. The 4 X news sources stay as they are, read less often |
| How much | About 65 scheduled X reads a day (today: 52). Hard cap 85 in any 24 hours, all purposes included |
| What it learns from others | Phase 2: a weekly list of the best posts from the accounts it reads, with their features, for you to turn into rules by hand. No automatic rules |
| Copy protection | A word-level check in code. A draft sharing 6 consecutive words with a stored post is dropped |
| Model cost | No new scheduled generations. Reply and quote drafts run when you press the button |
| Who posts | You. Nothing here approves, posts or replies |
| Deferred | Automatic playbook rules, embeddings, trend z-scores, the hold-out, more surfaces. Conditions for reviving each are in section 9 |

Three things in the ask are deliberately not built:

- **"Scrolling like a human" is not simulated.** The reader is a fixed, visible schedule of page loads from your own signed-in browser. No random delays for disguise, no fake scrolling, no header or fingerprint changes, no retry that pushes past a wall.
- **Likes are not a target.** In the 2026 ranker a like is worth a tenth of a reply.
- **The engine does not learn from its own output.** Only your decisions and your measured results feed back.

## Critique decisions

| # | Reviewer's point | Call | Reason |
|---|---|---|---|
| 1 | Phase 1 should read only what reply-first needs | Accepted | The corpus tier and deep reads fed statistics that cannot reach significance here |
| 2 | Quoting and replying to trending posts should be a first-class action; the hook is under-weighted | Accepted | A reply or quote borrows the parent's reach, and the pipeline already writes both for X sources. Hook keeps the top weight |
| 3 | Do not put the bare weight "20" in the writer prompt; treat shareability and replyability equally | Accepted | The weights multiply unknown probabilities; a local model would chase the number |
| 4 | Ignore the out-of-network factor; mention the new-author boost and steady niche posting | Accepted as a note | Nothing depended on the factor. The boost is real but unquantified, so it is a habit to suggest, not a mechanism to build on |
| 5 | The contrast statistics, Spearman at n of 12 to 22, and the hold-out are not meaningful | Accepted | 3 of 4 authors is chance, about 30 features went uncorrected, and 24 controls in 8 weeks decide nothing. All three are removed |
| 6 | Replace the automatic playbook with a human-review layer | Accepted | You can judge 10 posts a week better than a 1.5x threshold can |
| 7 | Defer embeddings, trends, the weekly model pass, `rule_support`, 0018, the `stopLocal` change | Accepted | None is needed for phase 1 or 2. The 6-word check covers copying for now |
| 8 | Cut the budget to 60 to 70 total, about 50 scheduled; keep 150 as a backstop | Partly | Scheduled drops from 117 to about 65 and the cap to 85. Not 50: the existing own-profile and news reads are 32 a day even after news is slowed, and fewer than 33 reply reads means a 2 h cadence on a 2 h window |
| 9a | Avoid the `rules` rebuild; store corpus rules as `origin='stats'` | Moot, with a warning | No corpus rules are written now. If revived, `origin='stats'` alone will not work: `refresh_stat_lessons` retires every `stats` rule on each run |
| 9b | Keep news independent of the new loop | Accepted | A wall pause on reply reads must not silence news. `ingest_loop` keeps its X sources |
| 9c | Reads you trigger must jump scheduled reads | Accepted | Scheduled reads now step aside when one of yours is waiting. The 30 s spacing itself cannot be jumped |
| 9d | Show the wait when Suggest replies queues behind a draft | Accepted | The candidate has a 2 h clock; the row shows time left and what it waits behind |
| 9e | Make the own-handle filter a typed `Store` method | Accepted | `posts` already holds other people's posts (the parents of your replies), so the convention is already load-bearing and unenforced |
| 10 | The fixed posting slots are unmeasured | Accepted | The Queue shows facts only: when you last posted and how many today |
| 11 | The `risk >= 6` drop is uncalibrated on a local model | Accepted | Risk becomes a flag on the card. Bait phrases stay a code check |
| — | No `send_to` field | Accepted | It cost output tokens to produce text nobody checks |

## 1. Data plan

### 1.1 Surfaces

| Surface | How it is read | Status | Used for | Phase |
|---|---|---|---|---|
| Pinned account profile `x.com/<handle>` | Fast path: one credentialed GET, no tab, newest 4 to 6 posts, `scrolls: 0`, `fast_only: true` | Works today (`comma/lib/x-html.ts`) | Reply and quote candidates; the weekly list | 1 |
| X news sources in `asterick.toml` | Fast path, by `ingest_loop`, unchanged | Works today | News; fast-moving posts to quote | existing |
| Own profile and `/with_replies` | Tab reader, 3 scrolls, every 6 h | Works today, unchanged | Own metrics, 24 h views | existing |
| Own profile after Post | Fast path, `checker.rs` schedule | Works today, unchanged | Finding the post; views at about 30 min and 2 h | existing |
| A post's reply thread | Tab, 1 scroll | Works today (`engine/reply.rs`) | Only when you press Suggest replies on a post with 5 or more replies | existing |
| List timeline, search, `/following` | Unknown | **Probe first**, deferred | — | later |
| For You, Explore, trends | Not read | — | Personalised or off-niche | never |

**Verify-first rule, for any surface added later.** `profileTarget` in `x-html.ts` refuses every non-profile URL before fetching, so nothing is known about the others. Before any code is written for one: run one `fetch(url, { credentials: 'include', headers: { accept: 'text/html' } })` in the Comma service worker console, and record status, final URL and the count of `role="article"` in `docs/design/research/learning-from-x.md`. Posts found: extend the fast path for that URL shape. None: it is a tab read, budgeted as one, or dropped. Phase 1 uses profiles only, so it needs no probe.

### 1.2 The author list

Phase 1 has one tier that is read: `reply`, 5 accounts, pinned by you.

- **Where the first 5 come from.** The Authors panel lists accounts you already reply to, taken from `posts.reply_to_handle` (no X read), and has a paste box for handles. You pin up to 5.
- **Follower counts** arrive with the first read (`profile_followers`), so the panel can show whether each account is in the reply band (section 5.4).
- **The X news sources stay in `asterick.toml`** and in `ingest_loop`. They are not authors in this table.
- **Growth** (accounts you follow, accounts that keep appearing, automatic tiering) is deferred. With 5 pinned accounts there is nothing to automate.

### 1.3 Daily budget

One page read is one `x_read_timeline` call. Comma starts at most one every 30 s for all callers; `BridgeClient` spaces Asterick's own 32 s apart.

| Slice | Path | Reads a day |
|---|---|---|
| Own profile, 2 pages every 6 h (existing) | tab | 8 |
| X news sources: 4 accounts, slowed from 120 and 180 minutes to 240 | fast | 24 |
| Reply tier: 5 accounts every 90 min over a 10 h active window | fast | 33 |
| **Scheduled** | | **65** |
| Reserve for reads you trigger: finding sent posts, Suggest replies, Refresh | mixed | 15 to 20 |
| **Cap, rolling 24 h** | | **85** |

Today's scheduled volume is 52 (44 news, 8 own profile). Slowing news to 240 minutes pays for most of the reply tier.

Rules, all enforced in code:

- **Cap.** Scheduled reads stop at 70 in a rolling 24 h; the cap for everything is 85. Counted from the `x_reads` ledger in `BridgeClient::call_text`, which every Asterick X read passes through. A read you trigger past 85 is refused with a plain message, not queued.
- **The cadence stretches, never the cap.** If pinned accounts × window ÷ cadence would pass the scheduled allowance, the loop lengthens the cadence and the panel says so.
- **Backstop in Comma.** `comma/lib/tools.ts` gets an independent limit of 150 reads per rolling 24 h across all callers, kept in extension storage next to the 30 s spacing. It covers the chat tool and any other caller.
- **Your reads go first.** `BridgeClient` counts user-triggered X reads that are waiting. The reply loop sends at most one read per 60 s tick and skips the tick when that count is above zero or a user read ran in the last 32 s. Worst case for a read you trigger: one fast read in flight plus the 30 s spacing. The spacing cannot be jumped.
- **Active window.** Reply-tier reads run 11:00 to 21:00 IST by default; you set it. Candidates are useless while you are away.
- **A wall stops the reply loop.** `stopped_by_wall`, a login redirect, a 429 or an error page pauses reply-tier reads for 6 h. A second one within 24 h pauses them until you press Resume. News ingest is separate and keeps running, with one change: after a wall an X source waits its full interval, not today's 5 minutes.
- **No disguise.** Fixed cadences, the browser's own headers, no jitter added to look human.
- **Kill switch.** One toggle on the Authors panel stops the reply loop. Comma's pause switch already stops everything.

## 2. Storage

Other people's posts go in `posts` and `metric_snapshots`. Both are keyed by status id and handle, `write_timeline` already fills them, and `posts` already holds other people's posts: the parents of your replies.

Two guards:

- **A typed own-handle scope.** A new `OwnHandle` newtype in `crates/core/src/store/`, built once from `[x] handle`. Every query that means "your posts" takes it and filters on it: `posts_by_handle`, `refresh_stat_lessons`, the attempt matcher in `store/attempts.rs`, `xlab::state_brief`. A query on `posts` without it must name the handle it wants. This replaces a convention with a signature.
- **`Store::record_author_page`** stores only posts whose handle is the page's owner and that are not reposts, because `followers_at` is the page owner's follower count.

### Migration `0015_reply_first.sql`

```sql
CREATE TABLE niche_authors (
    handle        TEXT PRIMARY KEY COLLATE NOCASE,
    tier          TEXT NOT NULL CHECK (tier IN ('reply','candidate','muted')),
    followers     INTEGER,
    followers_at  TEXT,
    added_at      TEXT NOT NULL,
    last_read_at  TEXT,
    next_read_at  TEXT,
    last_error    TEXT
);

-- Every X read Asterick makes: the budget, the UI meter and the audit trail.
CREATE TABLE x_reads (
    id       INTEGER PRIMARY KEY,
    at       TEXT NOT NULL,
    purpose  TEXT NOT NULL CHECK (purpose IN ('own','verify','reply_thread','news','reply_tier','chat')),
    by_user  INTEGER NOT NULL,                   -- 1: you pressed something
    url      TEXT NOT NULL,
    via      TEXT,                               -- 'html' | 'page' | null on failure
    posts    INTEGER NOT NULL DEFAULT 0,
    outcome  TEXT NOT NULL                       -- 'ok' | 'wall' | 'no_fast_path' | 'busy' | 'bridge_down' | 'over_budget'
);
CREATE INDEX x_reads_at ON x_reads (at);

CREATE TABLE reply_candidates (
    post_id     TEXT PRIMARY KEY REFERENCES posts (id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('band','fast')),  -- in the reply band, or a fast-moving post from a news source
    found_at    TEXT NOT NULL,
    followers   INTEGER,
    views       INTEGER,
    replies     INTEGER,
    vph         REAL,                            -- views per hour when found
    score       REAL NOT NULL,
    state       TEXT NOT NULL CHECK (state IN ('open','suggested','quoted','dismissed','expired')),
    expires_at  TEXT NOT NULL                    -- post time + 2 h
);

ALTER TABLE drafts ADD COLUMN scores TEXT;       -- the reviewer's scores as JSON; today only the total is kept
```

`crates/core/src/store/migrations.rs` gains one `include_str!` line. No `CHECK` on an existing table changes, so no table is rebuilt.

### Retention

Once a day, one transaction, never touching your own posts or the parents of your replies.

| Data | Kept |
|---|---|
| Snapshots of another account's post | All for its first 72 h; after 14 days only the newest |
| Other accounts' posts | 90 days |
| `reply_candidates` | 14 days |
| `x_reads` | 90 days |

About 60 fast reads a day at 5 posts is 300 snapshot rows a day before thinning.

## 3. Learning from others

### 3.1 Phase 2: a weekly list you read

Every Monday the Learned screen shows "Best posts from accounts you watch, last 7 days": up to 10 posts, at most 3 per account.

- **Ranking, in code.** Each post's last-seen views divided by the median for that account's stored posts. Only posts last seen at 20 h of age or more count, so young posts are not ranked on partial views.
- **Features, in code,** shown as plain chips: length band, line count, first line starts with a number, is a question, ends with a question, ends with " :", first person, image, video, GIF, link, quote. A new `crates/core/src/engine/features.rs`, about a dozen pure functions.
- **What you do with it.** Each row has "Add a rule from this". It opens the existing rule box with the chips as a starting line, for example "first line starts with a number", which you edit. The rule is saved as an ordinary `user` rule through `add_user_rule`. No new rule origin, no new table.
- **No rule is written automatically**, and no post text is ever copied into a rule.

It costs no X reads and no model calls: the posts come from the reply-tier reads already made.

Limits to state plainly: 5 accounts, their newest 4 to 6 posts per read, last-seen views instead of settled views. It is a reading list, not evidence.

### 3.2 How your rules reach the writer

Unchanged. `Store::learned_prompt` sends `user` and `review` style rules, `stats` lessons, 3 approved and 2 rejected examples. A rule you add from the weekly list is a `user` rule and ranks first, where only you can retire it.

### 3.3 Deferred: automatic rules from a corpus

The first version compared each author's top posts with that author's median posts and wrote rules when at least 4 authors agreed. Removed, for the reasons in the critique table. It becomes worth revisiting when all hold:

- at least 20 accounts have 30 or more settled posts each (which needs deep reads and a larger budget);
- rules require agreement well beyond chance for the number of features tested, not 60 % of 4;
- the weekly list has been used for a month, so there are hand-written rules to compare against.

If it is revived: keep contrasts within one author to control for audience size; cap playbook lines per feature group and require several authors and formats among examples, against format collapse; and do not store the rules as `origin='stats'`, which `refresh_stat_lessons` retires wholesale on each run.

## 4. Trend detection

### 4.1 Phase 1: fast-moving posts, without statistics

Reply-first needs "this post is moving now", not a z-score. After every reply-tier read and every X news read, code computes views per hour for each post under 2 h old (`views ÷ age`). That number ranks candidates (section 5.4). `fetch_x` in `engine/news.rs` already holds the timeline; it now also hands it to `record_author_page`, so news reads produce candidates at no extra cost and news still does not depend on the reply loop.

Story ranking for scheduled drafting is unchanged: `rank.rs` already scores coverage across sources and halves every 12 h.

### 4.2 Deferred: velocity z-scores and clustering

Per-source baselines by age band, a robust z-score, embedding-based story joining, Hacker News point snapshots and a "trending" flag on stories. Revisit when the reply and quote actions are in use and candidates are visibly mis-ranked by raw views per hour, or when stories that were on 3 sources within 6 h are regularly drafted too late.

## 5. Writing for the 2026 weights

### 5.1 What the weights say, and what they do not

X's ranker scores a post as the sum of weight × predicted probability of each action. Copy-link share 20, reply, quote and DM share 5, follow 4, like 0.5; mute −59, not interested −43, block −31.

- The weights multiply probabilities nobody outside X can see. A copied link is far rarer than a reply, so "20 beats 5" does not mean sendable beats answerable. Both are treated as equal aims.
- The numbers are not written into the writer prompt. A local model given "20" will chase it.
- The negative weights are large enough that one mute outweighs many likes. That part is safe to act on.
- The out-of-network factor is the same for every post from this account, so it is ignored.
- **New-author boost.** The ranker boosts authors with few impressions. Its size is not published. The cheap way to use it is the habit it rewards: post in one niche, every day, while small. The writer's skip rule for off-niche stories and `rank.rs`'s niche words already lean that way. This is opinion, not measurement.

### 5.2 Writer prompt (`crates/core/prompts/writer.md`)

Add after "What performs":

```
## What X rewards now
X shows a post to more people when it predicts they will send it to someone, reply to it or
quote it. Likes barely count. Mutes and "not interested" count heavily against a post.
Every post must be at least one of:
- Sendable: one developer would send it to one specific colleague. A fact worth forwarding,
  a find someone can use today, or a joke about a pain a specific kind of developer has.
- Answerable: a claim a developer can disagree with from their own experience, or a question
  with a one-line answer only practitioners have.
The first line decides whether anyone reads the second. Put the name, number or version there.
Never bait: "agree?", "thoughts?", "who else", ragebait, dunking on a named person, vague
outrage. Strangers mute those.
```

Also: format 6 (question) gains "answerable in one line from experience; never a poll of opinions". The JSON shape and `WRITER_TOKENS` are unchanged.

### 5.3 Reviewer prompt and scores (`prompts/reviewer.md`, `engine/review.rs`)

The reviewer's paragraph on ranking currently quotes weights; replace it with the same wording as above, without numbers. Scores:

| Score | Change |
|---|---|
| `shareability` | New. "Would a developer send this to one specific person? Say who in your head; 0 if nobody." |
| `replyability` | Narrowed to replies and quotes: "is there something to answer or argue with from experience?" |
| `risk` | New, 0 to 10, higher is worse. "Would a stranger mute this or tap not interested? Bait, ragebait, a dunk on a person, a tired joke, off-niche." |
| others | Unchanged |

`Scores::total` changes in one term only:

```
0.25·hook + 0.25·max(shareability, replyability) + 0.20·context + 0.15·voice + 0.15·specificity
```

- A post has to be sendable or answerable, not both; a sharp question is rarely forwarded. `max` gives the two equal footing.
- Hook keeps the largest single weight. The grounding, specificity and context gates, `MIN_SCORE` 6.5 and `READY_SCORE` 8.5 are unchanged.
- **Risk is advisory.** It is not in the total and drops nothing. At 6 or more the draft card shows "may read as bait" with the reviewer's fix. A local model scoring its own output is not calibrated enough to delete drafts.
- `REVIEWER_TOKENS` 900 to 1,000 for two more integers per draft.
- `checks.rs` `BANNED` gains the bait phrases: "agree?", "thoughts?", "who else", "rt if", "like if", "follow for", "drop a", "comment below". This is the hard gate, in code.
- `pipeline.rs` `keep` stores all scores as JSON in `drafts.scores`.
- `prompts/reply.md` gains: "a reply that earns a profile visit is worth more than one that earns likes: add the detail or the disagreement the post is missing".

### 5.4 Reply-first, and quoting fresh posts

At 28 followers almost every view comes from people who do not follow you. A reply or a quote is shown alongside someone else's post, to that post's audience. This is the highest-lift item in the design.

**Candidates**, in code, after each reply-tier read and each X news read. A post qualifies when it is:

- an original post, not a reply or repost, under 2 h old;
- from a pinned account in the reply band (`kind = 'band'`), or from an X news source and among that source's fastest posts by views per hour (`kind = 'fast'`);
- not already answered, quoted or dismissed by you; at most 2 open per account.

**The band.** The brief says accounts 2 to 10 times larger. Literally that is 56 to 280 followers today, accounts whose posts get tens of views. Recommended: 2 to 10 times your followers, but never below 500 to 30,000 while you are under 3,000. It is a setting, and a decision for you (section 10).

**Score:** `views per hour × (1 − age ÷ 2 h) × 1 ÷ (1 + replies ÷ 20) × niche match`. Niche match reuses the `NICHE` and `HIS_TOOLS` lists in `rank.rs`. Few replies so far ranks higher, since an early reply sits near the top of the thread.

**Surface:** "Fresh posts worth answering" at the top of `/x/replies` (`ui/src/x/Replies.tsx`), 5 rows at most. Each row shows the account, followers, views per hour, reply count, the text, and **time left** before the post turns 2 h old. Three buttons:

| Button | What happens |
|---|---|
| Suggest replies | `engine/reply.rs` `suggest_for_candidate`: uses the stored post. It reads the thread (one tab read) only when the post has 5 or more replies; below that there is nothing to avoid repeating. One generation on the user lane. Suggestions pass `check_style` and the duplicate check, are saved to `reply_suggestions`, and carry the intent link as today |
| Draft a quote | The stored post becomes a story through the same shape `x_items` produces and `record_news` (a news-source post already is one), then `pipeline::draft_story` runs on the user lane. The pipeline already writes for an X source as a reply or quote (`standalone = false`), and `/publish` already has `quote` mode. The drafts land in the Queue |
| Dismiss | The row goes |

For a `fast` candidate from a very large account the row leads with Draft a quote: a reply there is one among thousands, a quote stands on your own timeline. That ordering is a judgement, not a measurement.

**The wait is shown.** Both actions use the user lane and can wait up to about 90 s behind a draft in progress. While queued, the row reads "waiting behind: Drafting a story" from the gate snapshot the chat already uses, next to the time left.

Nothing is generated until you press a button, and nothing is sent.

### 5.5 What the Queue says about timing

The ranker halves a second post by the same author in one feed, and drops posts after 48 h. No posting times have been measured for this account, so the Queue suggests none. `ui/src/x/QueueHints.tsx` shows two facts from `posts`: "last original post 40 min ago" and "2 originals today". A draft whose story is over 24 h old is marked "late for this story". Slots can be added when there are 30 days of your own posts to read them from.

### 5.6 Near-duplicate check

Required for every engine draft and every reply suggestion: in `pipeline.rs` `keep` before `save_engine_draft`, and in `reply.rs` before a suggestion is kept. A new `engine/dedupe.rs`, pure code, using `xlab::verify::tokens`.

- Compared against every stored post by another account from the last 30 days, and the source post when the draft is a reply or quote.
- Dropped if it shares a run of 6 words with one, or, for drafts of 8 words or more, if 60 % of its distinct words are in one.
- The reason is logged with the post id. Common meme openers may trip the 6-word run; the log is how that gets noticed and tuned.
- When you edit a draft at approval, the same check runs on your text and only warns. It is your post.

## 6. Embeddings (deferred)

Not built now. Their three uses were exemplar retrieval, a meaning-level duplicate check and story clustering; the first and third belonged to deferred features and the word-level check covers the second for a corpus of 5 accounts.

Recorded for when they are revived:

- **Model:** `bge-small-en-v1.5`, Q8_0 GGUF, about 37 MB, 384 dimensions, CLS pooling. Posts are short and English, and the watchdog guards free RAM, so the smallest of the four candidates fits. Unbenchmarked on this data.
- **Where:** CPU, its own llama-server on `127.0.0.1:8081`, outside the GPU gate, started by the job engine (`jobs/apps/api/src/local-llm.ts`):

  ```
  llama-server.exe -m D:\AI\llama.cpp\models\bge-small-en-v1.5-q8_0.gguf
    --embedding --pooling cls -c 512 -b 512 -ub 512 -ngl 0 -t 4 -np 1
    --alias bge-small --host 127.0.0.1 --port 8081
  ```

- **Trap:** `stopLocal()` runs `taskkill /f /im llama-server.exe` and would kill the embedder with the chat model. It has to kill by PID first.
- **Use:** 3 to 5 exemplars of 200 characters or fewer and up to 6 rule lines add about 500 tokens to a writer prompt that today uses about 5,100 of its 13,784 input tokens. Duplicate thresholds (provisionally drop at cosine 0.90, flag at 0.85) must be calibrated on your own before-and-after edit pairs in `draft_events`.
- **Revisit when** the stored posts pass a few thousand and paraphrased copies get through the word check, or when automatic rules (3.3) are revived.

## 7. Measurement

No correlation is computed and nothing is held out. At this volume both would produce numbers that look like findings and are not.

**What is recorded, with no new X reads and no new table:**

- For a draft you posted: views at about 2 h and at about 24 h. `drafts.post_id` links to `metric_snapshots`; the checker's follow-up reads at +30 and +90 minutes give the first, the 6 h own-profile loop gives the second (the snapshot nearest 24 h, between 18 and 30 h).
- For a reply sent from a suggestion: views at about 24 h, the same way through `reply_suggestions.post_id`, plus the parent's views. Replies get no 2 h reading: they do not pass through `post_attempts`, and adding reads for them is not worth the budget.
- The reviewer's scores for every draft (`drafts.scores`), so that score-against-views can be examined once there are at least 30 posted drafts. Until then the panel shows the raw pairs only.

**How you judge it: after 4 weeks, on two numbers.** Median views of your replies, and followers.

A panel at the top of `/x/performance` (`ui/src/x/Performance.tsx`), fed by a new `GET /api/x/report`:

```
Since reply-first started                              day 12 of 28

Followers            28 -> 37
Replies sent         41          median views at 24 h   310     (before: 140, n=18)
  to fresh posts     29          median views at 24 h   420
  to other posts     12          median views at 24 h   120
Quotes posted         6          median views at 24 h   260
Original posts       19          median views at 24 h    58     (before: 61, n=22)

Posted drafts, score and views                         14 so far; no trend shown under 30
  8.1  ->   410 views      7.4  ->    52 views      6.9  ->   130 views    ...

Reading today        X reads 47 of 85 · 9 in a tab · no walls · 5 accounts watched
```

"Before" is the same median over the 28 days preceding the first candidate shown. Medians, counts and nothing else; every number has its n next to it.

Also on screen: draft cards (`ui/src/x/DraftCard.tsx`) show `shareability`, `replyability` and the "may read as bait" flag.

## 8. Model budget

The GPU runs one generation at a time at about 30 tokens a second. Nothing scheduled is added.

| Work | Lane | Generations | Size |
|---|---|---|---|
| Writer and reviewer changes | background, as today | 0 extra | about +250 input tokens; +100 reviewer output |
| Suggest replies on a candidate | user, on your click | 1 each; expect 5 to 10 a day | 700 tokens, about 25 s |
| Draft a quote on a candidate | user, on your click | one pipeline run, 4 to 9 generations; expect 1 to 3 a day | about 3 to 5 minutes |

Scheduled drafting stays at one story every 45 minutes, paused while 6 drafts wait.

Without the model, in code: all reading, the ledger and budget, candidates and their scores, the duplicate check, the bait phrases, the weekly list and its features, the timing facts, the report and retention.

If waiting behind a scheduled draft proves annoying, the fix is for `engine_loop` to skip its tick while a candidate is open, not a new lane.

## 9. Build

### Phase 1: prompt, reply-first, quote, ledger

Build in this order; each step leaves the app working.

| # | Item | Files |
|---|---|---|
| 1 | Migration 0015 | `crates/core/migrations/0015_reply_first.sql`, `store/migrations.rs` |
| 2 | `OwnHandle` and the audit of every `FROM posts` | `store/xlab.rs`, `store/stats.rs`, `store/attempts.rs`, `xlab/mod.rs` |
| 3 | Read ledger, the 70 and 85 limits, user reads first | `crates/core/src/bridge.rs`, new `store/reads.rs` |
| 4 | Comma backstop of 150 | `comma/lib/tools.ts` |
| 5 | Prompt and score changes of 5.2 and 5.3; bait phrases; `drafts.scores` | `prompts/writer.md`, `prompts/reviewer.md`, `prompts/reply.md`, `engine/review.rs`, `engine/checks.rs`, `engine/pipeline.rs`, `store/engine.rs` |
| 6 | Word-level duplicate check | new `engine/dedupe.rs`, `engine/pipeline.rs`, `engine/reply.rs` |
| 7 | Reply loop: pinned accounts, active window, one read a minute, wall pause | `crates/server/src/scheduler.rs`, `main.rs`, `config.rs` (new `[reply_first]` section: `cadence_minutes`, `window`, `band`), new `engine/authors.rs`, new `store/authors.rs` |
| 8 | News reads also store their page; X sources wait a full interval after a wall; sources slowed to 240 | `engine/news.rs`, `scheduler.rs`, `asterick.toml` |
| 9 | Candidates, `suggest_for_candidate`, Draft a quote | `engine/reply.rs`, `engine/authors.rs`, `store/authors.rs`, `routes.rs` (`GET /api/replies/candidates`, `POST …/{id}/suggest`, `…/quote`, `…/dismiss`) |
| 10 | Replies list with time left and the wait; Authors panel with the read meter, Pause and Resume; draft card scores and flag; timing facts | `ui/src/x/Replies.tsx`, `Learned.tsx`, `DraftCard.tsx`, `QueueHints.tsx`, `hooks.ts` |
| 11 | Report route and panel | `routes.rs`, new `store/report.rs`, `ui/src/x/Performance.tsx` |
| 12 | Retention | `store/authors.rs`, called daily from the reply loop |
| 13 | README: loops, routes, migration count, the read budget | `README.md` |

Acceptance:

1. **Scores.** For 10 stored stories, every kept draft has `shareability`, `replyability` and `risk` in `drafts.scores`. A reviewer answer with risk 9 still stores the draft, and the card shows the flag. A draft containing "agree?" fails in `checks.rs`. Unit tests cover the new `total`: a draft scoring shareability 9 and replyability 2 totals the same as one scoring 2 and 9.
2. **Budget.** Every X read from Asterick is a row in `x_reads`. With 70 scheduled rows in the last 24 h, the reply loop and news ingest make no X read, and a Post verification still does. With 85 rows, a triggered read is refused with a message. With the Comma count at 150, `x_read_timeline` refuses for every caller.
3. **No tab.** Every `reply_tier` and `news` row has `via = 'html'`. A fast-path miss is recorded as `no_fast_path` and is not retried in a tab.
4. **Your reads first.** With a scheduled read due and a user read waiting, the scheduled read is skipped for that tick. Test in `bridge.rs`.
5. **Wall.** A simulated `stopped_by_wall` on a reply-tier read pauses that loop for 6 h, shows on the Authors panel, and news ingest still fetches its feeds and Hacker News. A second wall within 24 h needs Resume. An X news source that hits a wall waits its full interval.
6. **Own posts.** `/x/performance`, the stats lessons and Post verification give the same results on a database with 500 stored posts by other accounts as without them. No query in `store/` reads `posts` for the user's own data without `OwnHandle`.
7. **Candidates.** A post under 2 h old by a pinned in-band account appears on `/x/replies` within one read cycle, shows time left, and is gone at 2 h. A reply or repost never appears. Dismiss removes it for good.
8. **Suggest.** On a candidate with fewer than 5 replies, Suggest replies makes no X read (no new `x_reads` row) and returns suggestions with intent links. With a draft in progress, the row shows what it waits behind.
9. **Quote.** Draft a quote on a candidate yields Queue drafts whose publish mode offers `quote` with the candidate's URL, and makes no X read.
10. **Duplicates.** A draft or reply sharing 6 consecutive words with a stored post by another account is not stored, and the log names the post.
11. **Report.** The panel shows followers, counts and medians with their n, and the raw score and views pairs. With fewer than 30 posted drafts it shows no trend line or correlation.
12. **Nothing posts.** No new route approves, publishes or sends. The existing approve and intent paths are untouched.
13. `cargo test`, `cargo clippy`, the Comma tests and the UI build pass.

### Phase 2: the weekly list

`engine/features.rs`, a query for the week's best posts, the list on `ui/src/x/Learned.tsx` with "Add a rule from this" wired to the existing `POST /api/learning/rules`. No migration.

Acceptance: the list holds at most 10 posts and 3 per account, only posts last seen at 20 h or older; each shows its chips; adding a rule creates a `user` rule whose text contains none of the post's words beyond the chip wording; no X read and no model call is made to build it.

### Decision point: 4 weeks after phase 1

Read the report. If the median views of replies to fresh posts and the follower count have not moved, the bottleneck is not data, and nothing below should be built. If they have, pick from the deferred list by what you actually missed.

### Deferred

| Item | Revisit when |
|---|---|
| More accounts, deep reads, growth from follows and appearances | You routinely run out of candidates with 5 accounts |
| List timeline as one read for all reply targets | After a probe; it could replace the 33 reply-tier reads with about 15 |
| Automatic rules from a corpus | The conditions in 3.3 |
| Embeddings | The conditions in section 6 |
| Velocity z-scores, clustering, trending stories | The conditions in 4.2 |
| Score-against-views analysis, any reweighting of the total | 30 posted drafts with 24 h views |
| Measured posting slots | 30 days of your own posts |
| Learning from what you scroll past yourself | You ask for it; it records your own browsing locally |

## 10. Risks and your decisions

### Risks

- **Terms of service, stated plainly.** X's developer guidelines prohibit scraping and automation outside the API. Reading logged-in pages on a schedule is that, whatever the volume, and it uses your account's session. The possible outcomes are rate limits, a temporary lock, or suspension of @vishubissa1. Nobody outside X can put a number on the chance. Asterick already does this at about 52 scheduled reads a day; this design raises it to about 65. Low volume, no tab for most reads and stopping at the first wall lower the exposure and do not remove it, and declining to disguise the reader means it is also not hidden. The only zero-risk options are the paid API or not reading.
- **It may not work.** The claim that replying to larger accounts beats original posts at this size is practitioner opinion. The 4-week check exists to find out cheaply.
- **The weights can change.** X can edit them any day. The prompts describe behaviour, not numbers, so a change needs a wording edit at most.
- **Bait drift.** Writing for replies drifts toward bait. The phrase list, the risk flag and your approval are the brakes; the flag is only as good as the local model.
- **Copying.** The 6-word check catches lifted wording, not a close paraphrase. With drafts written from the source story and no other accounts' posts in the writer prompt, paraphrase is unlikely; it is the first thing to recheck if exemplars are ever added.
- **Replying fast, badly.** A 2 h clock invites low-effort replies. `check_style` and the reply prompt's rules apply, and nothing is sent without you.
- **Slower news.** X news sources move from every 2 to 3 hours to every 4. A launch post can reach the Queue up to 4 h late; feeds and Hacker News are unaffected.
- **Stored data.** Other people's public posts are kept locally for 90 days and sent nowhere.

### Decisions you need to make

| # | Decision | Recommended |
|---|---|---|
| 1 | Accept the ToS risk of about 65 scheduled reads a day, up from 52? Saying no still leaves the prompt changes and Draft a quote on the 4 existing news sources | Your call; the reply loop does not ship without a yes |
| 2 | Which 5 accounts to pin, and the reply band: literal 2 to 10 times your followers (56 to 280 today), or floored at 500 to 30,000 until you pass 3,000 | Floored; pick accounts you would reply to anyway |
| 3 | Active window for reply reads, and with it the volume: 10 hours at 90 minutes is 33 reads; 4 accounts at 120 minutes is 20 | 11:00 to 21:00 IST, 5 accounts, 90 minutes |
| 4 | Slow the 4 X news sources to every 240 minutes to pay for the reply reads? | Yes |
| 5 | Commit to the 4-week check before building anything on the deferred list | Yes |
