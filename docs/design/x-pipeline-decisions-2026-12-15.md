# X pipeline: decisions on the 2026-12-15 audit (made autonomously, owner asleep)

Source: `x-pipeline-audit-2026-12-15.md` (Fable, 0ffc50a). Rule from the brief: where advice conflicts with the owner's own decision, the owner wins; build the safest version that respects him and record the objection.

| Audit item | Decision | Reason |
|---|---|---|
| 1. Make the UI true about `auto_reply_any` | **Do** | A pure correctness fix: four screens claim "only flagged accounts" while the owner's switch sends to any account that passes. No conflict with his choice. |
| 2. Narrow the niche word list (drop crypto/markets) | **Don't do; objection recorded** | It changes which posts count as his niche, which is his call. He added the crypto search himself and turned on "send any reply that passes" on 2026-12-15. Objection: crypto bait posts are the most likely place for an automatic reply to embarrass him, and 181 of 431 candidates come from that search. Ask him. |
| 3. Remove or pause the crypto search | **Don't do; objection recorded** | The audit itself says it needs the owner's nod. Same reasons as item 2. |
| 4. Confirm the watched accounts are back | **Do, at the next start** | Verification only (the revive shipped in 3a15c90). |
| 5a. A cheaper reader for `worth` (Flash first) | **Do** | It saves Claude quota and changes no owner rule. Rules kept: Sonnet/Opus only, never Haiku, judge Opus. |
| 5b. Put caps on Claude routes | **Don't do** | The owner said "no cap on Relay" (2026-12-14). |
| 6. Show when Auto falls back (`seen_at + 18 h`) | **Do** | Display only; the guard is unchanged. |
| 7. Smoke check: Gemini web | **Do** | The smoke check reports Gemini web as INFO while `reply`/`quote` still name `comma:gemini-web`. Make it a real check until the AI Studio cutover (phase 4) removes those steps. |
| 8. Why no post draft is made | **Investigate (read-only), report** | It needs Relay quota and live data. Do the read-only part now. |
| 9. Remove dead configuration (the `judge` route, the Home-timeline fact, stale toml comments, learning rows) | **Do, carefully** | Dead config misleads. Note that `judge` holds the owner's Opus-only rule: keep the rule's effect on the `check` route before removing the dead `judge` route. A migration takes the next free number after 0052 (reserved for AI Studio), so 0053. Back up the DB first. |
| 10. Write the table drop list | **Do (doc only)** | Doc only; no drop migration tonight (the plan said drop no tables). |
| 11. Later features | **Don't do** | Out of scope; owner's choice. |

**Constraints tonight:**
- The PC is low on RAM (0.4–3.4 GB free; the ChatGPT app holds several GB). Claude Code stopped Asterick twice.
- **Builds only with `-j 1`, `CARGO_INCREMENTAL=0`, and only while at least 3 GB is free.** No live restarts: Asterick stays down until the owner frees memory (the harness instruction).
- Step 4 (the full Sonnet tester pass, checklist §7 of the audit) runs once memory allows.
