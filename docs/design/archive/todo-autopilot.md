# To do: autopilot scheduling through X's own "Schedule post"

Decided by the user on 2026-12-12: "X has schedule post, so we can use it often and you don't need to ask me to post or not, but make sure posts are best and up to date." This replaces "the user approves every post" for original posts only, behind the guardrails below. Build after the providers build lands.

## How it works
- **Comma:** `x_compose` gains a `schedule_at` mode.
  - It fills the text and media as today.
  - It clicks "Schedule post", sets the date and time in X's scheduler, and confirms.
  - It verifies the composer reports the post as scheduled.
- **The send-control guard changes.** "Schedule" and "Confirm" may be pressed ONLY when all of these are true:
  - the call carries `schedule_at` from Asterick's autopilot;
  - autopilot is on;
  - the time is at least 60 minutes ahead.

  Pressing Post, Reply or Send directly stays refused.
- **Asterick autopilot:** a scheduler task picks drafts and schedules them. It reuses `post_attempts` to confirm the post once its time passes.

## Guardrails
A draft is scheduled only if it passes every gate:
- reviewer total ≥ 8.0, configurable;
- claim verification passed;
- no risk or bait flag;
- the 6-word duplicate check passes;
- for news, the story is under 24 h old at the scheduled time;
- build-in-public episodes are always fine.

Pacing limits:
- at most 3 originals a day;
- at least 3 h apart;
- only between 09:00 and 23:00 IST;
- never two posts from the same story.

Safety window and visibility:
- Each post is scheduled at least 60 minutes ahead.
- The X Manager shows "Scheduled on X", with time, text and a cancel/edit link to X's scheduled list.

Off switch and auto-pause:
- An off switch in X Manager.
- Autopilot pauses itself on an X wall, a scheduling failure, two failed verifications in a row, or a confirmed post that X removed.

Replies (updated by the user on 2026-12-12: "we can have infinite replies, but only where it will make sense"):
- There is no daily cap. A reply goes out only if all of these are true:
  - it adds something specific to that post;
  - the post's image and any quoted post were understood (image/quote context available);
  - claims are verified;
  - there is no bait or risk flag;
  - the target is relevant to the niche.
- Pace replies, e.g. at most a few per hour, to protect reach. Spammy patterns get mutes, which X weights at −59. This is not evasion.
- Replies use X's composer through `x_compose` (Reply mode). They are posted immediately only under autopilot replies, which has its own switch, and are verified with reply attempts.

Config: `[autopilot] enabled, min_score, per_day, min_gap_hours, window, lead_minutes`.
