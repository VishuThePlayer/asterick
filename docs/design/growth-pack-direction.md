# Growth pack and the Kobra swap: code direction (Fable, 2026-12-13)

Design and sketches only. Paths are under `crates/core/` unless they start elsewhere; line numbers are main at `0d307ec`.

Two things I could not read and worked around:
- George's hook post and Shakshi's post are not in the repo or the stored posts. G1 is built from the five checks as the owner gave them; G4's example is his.
- I have not confirmed that X's search payload carries the "follows you" field (G2). The task says how to check before relying on it.

## Order, and what collides with chat L1

| Task | Touches | Collides with chat L1? |
|---|---|---|
| K | `ui/src/chat/ChatPage.tsx`, `TurnView.tsx`, `ui/src/shell/Sidebar.tsx` | **Yes**: L1 edits `ChatPage.tsx:41, 53, 91, 146`. Land K first (it is 30 minutes) or after L1 merges, never beside it |
| G1, G3 | `src/engine/project.rs`, `pipeline/project.rs`, `review.rs`, `prompts/` | No |
| G2 | `comma/lib/x-search.ts`, `src/store/`, `src/autopilot/`, a migration | No code overlap. The chat spec names migrations 0040 to 0043: whoever lands first takes the next free number |
| G4 | `src/engine/reply.rs`, `src/autopilot/replies.rs`, `prompts/` | No. Nothing here touches `providers/router.rs` |

Suggested order: K, G4, G3, G1, G2. G1 and G3 edit the same two prompts, so one agent does both.

---

## G1. The hook step: five first lines, the best one kept

- **Why:** hook was the weakest mark in the lab (4.4). Today each version gets the one first line the writer happened to type.
- **Design, with no extra model call:** the writer gives each version five first lines. Code checks drop the ones that fail. The reviewer, which already reads every version once per round, picks the best of the survivors in that same call. Code swaps it in and re-runs the version's checks.
- **Files:**
  - `prompts/project_writer.md`: a new section after "Every version" (line 26), and the JSON line at the end.
  - `src/engine/project.rs:522` (`PostReply`), `:505` (`Take`): add `hooks: Vec<String>`.
  - new `src/engine/hook.rs`: the code checks.
  - `prompts/reviewer.md:18` and its JSON line (`:35`); `src/engine/review.rs:104` (`Review`): add `best_hook: Option<usize>`.
  - `src/engine/pipeline/project.rs:414` (`mark`) and `:519`: pass the hooks, apply the pick, re-check.
- **Writer prompt, the new section:**

```
## The first line (five tries per version)
The first line decides whether anyone reads the second. For each version write the post, then give
"hooks": four other first lines that could replace yours with the rest of the post unchanged. Each of
the five must pass all of these:
- mirror: it is about something the reader does, owns or is annoyed by, not about you finishing work.
- half guess: the reader can half guess what comes next and wants to see if they are right.
- one surprise: exactly one thing they did not expect. Not none, not two.
- exact: a number is the exact one from the FACTS ("1,155 tokens"), never "about 1,000" or "over 1k".
- one breath: 14 words or fewer, no brackets, one comma at most. Read it aloud once.
The five must differ in how they open, not in two swapped words.
```
  JSON, per post: add `"hooks": ["...", "...", "...", "..."]`.
- **Code checks** (`hook.rs`), run on all five (the version's own first line plus the four):

```rust
pub struct Hook<'a> { pub line: &'a str }

/// Why a first line cannot be used, or None.
pub fn fails(line: &str, facts: &str) -> Option<&'static str> {
    let words: Vec<&str> = line.split_whitespace().collect();
    if words.len() > 14 || line.chars().count() > 90 { return Some("longer than one breath"); }
    if line.contains(['(', ')', ';']) || line.matches(',').count() > 1 { return Some("not one breath"); }
    if HEDGES.iter().any(|h| has_phrase(&line.to_lowercase(), h)) { return Some("a rounded number"); }
    // "about", "around", "roughly", "nearly", "almost", "over", "~", "k+" before a digit
    if numbers(line).any(|n| !facts.contains(n)) { return Some("a number that is not in the facts"); }
    if avg_word_len(&words) > 5.5 || words.iter().filter(|w| w.len() > 11).count() > 1 {
        return Some("too heavy to read at a glance");   // the grade-level stand-in
    }
    None
}

/// The post with its first line replaced.
pub fn with_first_line(text: &str, line: &str) -> String {
    match text.split_once('\n') { Some((_, rest)) => format!("{line}\n{rest}"), None => line.to_owned() }
}
```
  Mirror, half guess and one surprise are judgement, so they go to the reviewer.
- **Reviewer prompt,** added under the hook line: 
  "HOOKS lists, per draft, the first lines it could open with (0 is the one it has). Pick the one that best passes all three: it mirrors the reader, it lets them half guess what follows, it holds exactly one surprise. Judge each with the rest of the post under it. Give `best_hook`: its number. Score `hook` for the post as it reads with that line."
- **Pipeline:** in `mark`, send the surviving hooks; after the review, if `best_hook` is not 0, `version.text = with_first_line(...)`, then `check_one` again (`:301`). If the swapped text fails, keep the original line. Store the five and the pick in the version's notes, with no migration.
- **Tests:** in `hook.rs`: `a_line_longer_than_one_breath_fails`, `about_a_thousand_fails_and_1155_passes`, `a_number_not_in_the_facts_fails`, `the_first_line_is_swapped_and_the_rest_kept`. In `pipeline/project.rs`: `the_reviewers_pick_becomes_the_first_line`, `a_swap_that_breaks_a_check_is_undone`.
- **Done:** a story still costs 5 calls; every stored version shows which of five lines was chosen; the retest's hook mean is reported against 4.4.

## G2. Mutuals first

- **Why:** a reply counts 5, plus 15 when viewer and author follow each other. Asterick does not know who follows him.
- **Learn it without new reads, in this order:**
  1. The search watch already fetches X's user object for every author (`comma/lib/x-search.ts:95-107`). Check one saved response under `comma/lib/fixtures/` for `relationship_perspectives.followed_by` (newer shape) or `legacy.followed_by`. If it is there, add `author_follows_me: boolean | null` to `SearchPost` beside `followers`.
  2. Look for the same field in the profile payload that `comma/lib/x-html.ts` parses. Same output field.
  3. A switch per account in Setup, Accounts and searches, for what the data misses. He has about 40 followers; by hand is fine.
  - If neither payload has the field, ship step 3 alone. Do not add a followers-page read for this.
- **Store:** an additive migration: `CREATE TABLE x_relations (handle TEXT PRIMARY KEY COLLATE NOCASE, follows_me INTEGER NOT NULL, source TEXT NOT NULL, seen_at TEXT NOT NULL)`. A hand-set row (`source = 'you'`) is never overwritten by a read. Write it where search pages and profile reads are recorded (`src/store/searches.rs` `record_search_page`, `src/store/authors.rs` near `:716`).
- **Order:**
  - `src/store/authors.rs:190` (`FreshPost`): add `follows_me: bool`, joined from `x_relations` in `fresh_posts_up_to` (`:927`). The list's sort (`:1004`) puts mutuals first, then as now.
  - `src/autopilot/mod.rs:483` (`target_score`): one more argument.

```rust
/// A mutual's post is worth as much as one moving about four times as fast.
const MUTUAL_BONUS: f64 = 1.5;
pub fn target_score(views: i64, replies: i64, age_minutes: i64, sent_to_author: usize, mutual: bool) -> f64 {
    // … as now …
    (views / age).ln_1p() - 0.5 * replies.ln_1p() - sent + if mutual { MUTUAL_BONUS } else { 0.0 }
}
```
  - `src/autopilot/replies.rs:260` passes `post.follows_me`. Nothing else changes: a mutual still needs the Auto flag to get an automatic reply, and the caps hold.
  - UI: "follows you" beside the handle on Today's rows; a "Follows you" switch column in Setup.
- **Tests:** `a_mutuals_post_outranks_a_faster_strangers_post_within_the_bonus`; `a_hand_set_relation_survives_a_read`; `a_mutual_without_the_auto_flag_still_only_gets_a_draft`; in `comma/lib/x-search.test.ts`, `the_author_follows_me_flag_is_read` (only if the field exists).
- **Done:** the mutuals he marks sort to the top of "Ready to send" and "Other fresh posts".

## G3. Aim for the send (copy-link share, weight 20)

- **Files:** `prompts/project_plan.md` (one field), `prompts/project_writer.md` ("Every version"), `prompts/reviewer.md:22` and `:35`, `src/engine/review.rs:104`.
- **Plan, one more field:** `"send_to": the one kind of person who would forward this to a friend, and why (a number that settles an argument, a setting they can use today, a joke about their pain). "nobody" is an allowed answer.` It goes into the BRIEF (`project.rs:570`, `plan_block`).
- **Writer, one line:** "Write it so the person in `send to` would forward it without adding a word: it must make sense pasted alone into a chat."
- **Reviewer, the shareability line becomes a question with an answer:** "would someone send this to a friend? Name who in `sent_to` (\"a friend running a local model on 12 GB\"). If you cannot name anyone, `sent_to` is \"\" and shareability is 3 or less." JSON adds `"sent_to": "..."`.
- **Code:** `Review` gains `sent_to: String` (`#[serde(default)]`); after parsing, an empty `sent_to` caps `shareability` at 3, so the rule does not depend on the model obeying. Show `sent_to` in the version's notes.
- **Tests:** `no_one_to_send_it_to_caps_shareability`; `the_brief_carries_send_to`.
- **Done:** every marked version names who would forward it, or is capped.

## G4. Ranking notes for the reply writer

- **Why:** under a post about growth on X, a sharp reply states a fact from X's own code. Today the writer has none and the checks would reject the number as unsupported.
- **New file** `prompts/x_ranking_notes.md`, nine lines. Where `research/learning-from-x.md` (a press summary: like 0.5, not interested -43) and the review's own read of `param.rs` on 12 December (0.708, -55.72) differ, these use the direct read:

```
RANKING NOTES (from X's published ranking code, xai-org/x-algorithm, 2026; defaults that X can change)
- A post's score is the sum of weight times the predicted chance of each action.
- Copy-link share 20. Reply 5. Quote 5. DM share 5. Follow from the post 4. Repost 1. Like about 0.7.
- A reply counts 5 + 15 when the viewer and the author follow each other. Original posts only.
- Bookmarks have no weight in the file.
- Mute about -59, "not interested" about -56, block -31, report -234.
- Posts older than 48 hours are dropped. Out-of-network posts are scaled by 0.75.
- Each further post by the same author in one feed counts half.
- New authors get a lift in a post's first two hours while it is under 200 impressions.
- No link penalty and no Premium multiplier appear in the code.
```
- **When:** only for a post about growth on X. In `src/engine/reply.rs`:

```rust
const RANKING: &str = include_str!("../../prompts/x_ranking_notes.md");
static GROWTH: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r"(?i)\b(algorithm|algo|for you|impressions|bookmarks?|shadow ?ban|reach on x|grow(ing|th)? on (x|twitter)|x growth|reply guy|engagement farming|creator (rewards|payouts?))\b",
).unwrap_or_else(|_| unreachable!("a fixed pattern")));

pub fn about_growth(post: &str) -> bool { GROWTH.is_match(post) }
```
  - `user_prompt` (`reply.rs:287`): when `about_growth(text)`, append the notes after the web context.
  - The same notes are appended to the `source` the judge and `numbers_in_source` read (`src/autopilot/replies.rs`, where `ReplyInput.source` is built), so "bookmarks weigh 0, replies 5" is grounded.
- **Reply prompt, one rule** in `prompts/reply.md`: "RANKING NOTES appear only under a post about growth on X. Use one of them at most, as something from X's published code, in his words (\"bookmarks weigh 0 in the code, replies 5\"). Never as what X surely does today, and never under any other post."
- **Tests:** `a_growth_post_gets_the_ranking_notes_and_a_stove_post_does_not`; `a_number_from_the_notes_counts_as_in_the_source`; `the_notes_are_nine_lines_or_fewer`.
- **Done:** a pasted growth post yields an option that cites one weight and passes the checks; no other post's prompt contains the notes.

---

## K. The Kobra swap

Kobra's free tier is for personal use. Two files hold its code; both are small.

| File | Users | Replace with |
|---|---|---|
| `ui/src/kit/kobra/Conversation.tsx` (92 lines) | `ui/src/chat/ChatPage.tsx:7, 100, 138`; `ui/src/chat/TurnView.tsx:3, 27-32, 58, 95` | Our own `ui/src/chat/Bubble.tsx`, plain elements and our CSS |
| `ui/src/kit/kobra/ThemeIcon.tsx` (75 lines) | `ui/src/shell/Sidebar.tsx:11, 135` | Our own `ui/src/shell/ThemeIcon.tsx` on lucide `Sun` and `Moon` (ISC) |

Arc's `ChatThread` (MIT) is already the scroller in `ChatPage.tsx:6`; it has no bubble, so the bubble is ours. Write both from the behaviour below, not by editing the Kobra files.

- **`Bubble.tsx`:** same three names and props, so the users change one import line each.

```tsx
import { motion, useReducedMotion } from "motion/react";
import { motionTokens } from "../kit/arc/motion-tokens";

export const Conversation = (p: ComponentProps<"div">) => <div {...p} className={cx("bubbles", p.className)} />;

export function ConversationBubble({ variant = "muted", align = "start", animated = false, className, ...rest }: BubbleProps) {
  const still = useReducedMotion();
  const props = { "data-slot": "conversation-bubble", "data-variant": variant, "data-align": align, className: cx("bubble", className), ...rest };
  return animated && !still
    ? <motion.div {...props} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: motionTokens.enter, ease: motionTokens.ease }} />
    : <div {...props} />;
}
export const ConversationContent = (p: ComponentProps<"div">) => <div data-slot="conversation-content" {...p} className={cx("bubble-content", p.className)} />;
```
  CSS in `ui/src/styles.css` beside `.thread` (line 152), on our tokens: `.bubble[data-variant="muted"]` fits its content up to 80% with the surface fill; `[data-align="end"]` sits right; `[data-variant="ghost"]` is full width with no fill or padding; `.bubble-content` has our large radius with the small one on the tail corner, and `unicode-bidi: plaintext`. Keep the `data-slot` and `data-align` attributes: `styles.css:154-157` selects on them. Use the names `motion-tokens.ts` really exports.
- **`ThemeIcon.tsx`:** same props (`dark`, `size`, `strokeWidth`, `className`).

```tsx
export function ThemeIcon({ dark = false, size = 16, strokeWidth = 1.75, className }: Props) {
  const Icon = dark ? Moon : Sun;
  return (
    <span className={cx("theme-icon", className)} style={{ width: size, height: size }} aria-hidden="true">
      <Icon key={dark ? "moon" : "sun"} size={size} strokeWidth={strokeWidth} className="theme-icon-glyph" />
    </span>
  );
}
```
  `.theme-icon-glyph` enters with a 90 degree turn and a fade on the shared curve; reduced motion shows it at rest.
- **Then:** delete `ui/src/kit/kobra/`. Reword the four comments that name Kobra (`ui/src/styles.css:20, 49`, `ui/src/shell/shell.css:83`, `ui/src/kit/tailwind.css:3`) to describe the value without the name; the values themselves stay.
- **Verify:** `grep -ri kobra ui/src` finds nothing; `npx tsc --noEmit` and `npm run build` pass; one screenshot of the chat with a sent message and a reply, and one of the sidebar in each theme, beside the same views before the change. The bubble's corners, width and the reply's full-width layout must match.
- **Done:** the folder is gone and the three screenshots match.
