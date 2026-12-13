# Overnight goal: implement the X pipeline review

The owner is asleep. Do not stop to ask anything. Decide open questions with your best judgment (use Fable for hard
calls), write each decision and its reason in the final report, and keep going. Only the hard rules at the end limit you.

## Context
- Repo: C:\coding\asterick (Rust in crates/, UI in ui/ and web/, the Comma extension in comma/, config asterick.toml).
- Read in full first: docs/design/x-pipeline-review-fable-2026-12-12.md, docs/RUNBOOK.md, docs/design/README.md.
- Browser actions only through the owner's Comma extension (/v1/comma/call). Never use Claude in Chrome.

## Owner's overrides (they win where they conflict with the review)
1. Automation is the main point of Asterick. Do NOT delete autopilot, automatic replies, scheduling, one-tap send, or
   the reply drafting and judges. The owner is unsure whether automatic replies should be on by default: Fable must
   weigh this with evidence (account risk vs. growth vs. the owner's time) and recommend defaults and safety limits
   (rate caps, niche-only targets, quiet hours, kill switch). Implement that recommendation as settings and toggles;
   the code and the UI controls stay.
2. Where the review cuts or merges a tab or service, move its keys, settings and shortcuts into the surviving place
   (the reply flow, or Setup) instead of deleting them. Nothing configurable disappears.
3. Comma keeps its Gemini integration (gemini_web with thinking and aspect_ratio). Do not remove or downgrade it.
4. Everything else in the review may be implemented, cuts included.

## Phase 0: Fable challenges the plan first
- Spawn Fable (model fable, effort high) as advisor with the review, this file and the code.
- Fable must not simply agree. It must: (a) state where it disagrees with the overrides and justify each point with
  evidence; (b) list its open questions and answer each itself, with a reason; (c) propose improvements or a better
  order, with reasons; (d) write the final ordered plan, marking what the overrides change.
- If Fable disagrees with an override, the override still wins: build the safest version that respects it, and record
  the objection.
- Save Fable's response to docs/design/x-pipeline-plan-fable-review.md, then continue to Phase 1.

## Phase 1: Implement with subagents matched to the task
- Fable: architecture decisions, the whole UI, anything needing taste. Sonnet: multi-file Rust and TypeScript work.
  Haiku: mechanical work (renames, config, moving settings, builds, linters, dead-code greps). Justify each choice in
  one line in the report.
- Haiku and Sonnet agents may use the owner's Claude usage. Tell each one to be token-efficient (read only needed
  files, short reports) without losing quality; escalate to a stronger model instead of guessing.
- Run independent tasks in parallel, with a worktree for each code-editing agent.
- Before any cut, list exactly what it deletes (files, tables, routes) and confirm nothing on the keep list is hit.

## UI (Fable owns it; if Fable is unavailable use Opus and say so)
- Clean, distinctive, no generic "AI slop" look. Follow the review's tab plan (Today, Posts, Setup), keeping the reply
  and automation controls. Keep the existing Asterick tokens and primitives unless Fable gives a reason to change.
- Unverified inspiration list. Look at each first and use only what fits React and Vite in ui/, has an acceptable
  license and actually helps (using none is fine; explain what you took and why): affectui.com, horizonx.so,
  libraries.dev, bencho.dev, boardui.com, beui.dev, transitions.dev, uiarc.dev, kobra.systems, evilcharts.com.
- Gmail access is available. If a library needs a free account, you may sign up with the owner's Gmail and read the
  verification email with the Gmail tools. Free plans only: no card, no trial needing a card. List every account
  (site and username) in the report; keep any passwords you set in a file outside the repo.

## Phase 2: Tester agent
- Sonnet for end-to-end and judgment checks; Haiku is enough for mechanical runs. Say which model ran which check.
- Check: cargo build, test and clippy; UI typecheck and build; every remaining tab loads; reply draft, judge and send
  path in dry run; autopilot scheduling in dry run; Comma's Gemini call; every key and setting still present after moves.
- Fix what fails and retest until everything passes, or document why something cannot pass.

## Hard rules
- Never post to X, send a real reply or press Schedule. Leave autopilot and automatic replies switched OFF overnight,
  with Fable's recommended defaults ready for the owner to switch on in the morning.
- Change `press = "post"` in asterick.toml to `press = "schedule"`.
- Feature branch, not main. Small logical commits. Do not push or merge.
- No payments. Back up the database before any migration that drops tables; never delete data files.
- Never print or commit secrets; read keys from the environment.
- Finish with docs/design/overnight-report.md and a final message: what changed, what was cut, what was kept because
  of the overrides, every decision made for the owner and why, Fable's automation recommendation and any unresolved
  disagreements, accounts created, test results with real output, and anything skipped or unverified.
