# Overnight report: X pipeline review (2026-12-12/13)

Work in progress. This file is the log of decisions as they are made.

## Decisions made for the owner
| # | Decision | Reason |
|---|---|---|
| 1 | Both autopilot channels switched off through `PUT /api/autopilot/{posts,replies}/switch {"on":false}` at the start | Hard rule: autopilot stays off overnight |
| 2 | `press = "post"` changed to `press = "schedule"` in asterick.toml (commit 11eeb3c) | Hard rule |
| 3 | Work on branch `feat/x-pipeline-review`, cut from main at e9959ca | Hard rule: feature branch only |
| 4 | Owner, in chat during the run: auto-replies or anything switched off may be switched back on if a test needs it. Dry runs stay the default, and every switch-on is logged here | Owner's later instruction narrows the brief's hard rule |
| 5 | Ran the UI library vetting in parallel with Fable's Phase 0 (Sonnet) | It does not depend on the plan, and running it now saves time |

## Model choices
| Agent | Model | Why |
|---|---|---|
| Phase 0 challenge | Fable, high effort | Architecture and judgment, as the brief requires |
| UI library vetting | Sonnet | Web reading plus a judgment of fit with the stack; no taste-level design work |

## UI libraries (see ui-libraries-vetting.md)
- Use: affectui.com (free MIT single-file components; we'll take ideas from the Approval Card, Tool Call Card and Agent Monitor patterns) and transitions.dev (MIT easing and duration values go into our tokens).
- Ideas only: libraries.dev, bencho.dev, boardui.com, beui.dev, uiarc.dev and evilcharts.com, because they need Tailwind or shadcn, or their license is unclear.
- Skip: horizonx.so (paid only) and kobra.systems (free tier is for personal use and it needs Tailwind).
- Accounts created: none. No site needed one.

## One Gemini key (owner's request during the run)
- Asterick: `[providers.gemini] key_envs = ["GEMINI_API_KEY"]` and the matching code default (commit 932fe57, on the feature branch).
- Relay: the fallback reads only `GEMINI_API_KEY` (relay commit b2d9b02, on Relay's master: Relay has no remote and no branch flow, and this is outside the review).
- Deleted `GEMINI_API_KEY_2` and `GEMINI_API_KEY_3` from the Windows user environment. `GEMINI_API_KEY` stays.
- Effect: the Gemini free-tier daily budget is now one key's worth, so expect more falls to the next model in each route. Already-running processes keep the old variables until they restart.
