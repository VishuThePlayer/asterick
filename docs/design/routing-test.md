# Routing service test, 2026-12-14

Binary `target-routing/release/asterick.exe` (branch feat/routing-service), run on port 8795 against a
`VACUUM INTO` copy of the owner's DB (`C:\coding\_scratch\routing-test`). The copy's toml had port, DB,
web_dir changed, `dry_run = true`, posts/replies/ship_log/x_search disabled, the copy's autopilot modes
set off, abilities empty, and the job engine and Comma endpoints pointed at a dead port (127.0.0.1:9),
so nothing could reach X. The live app on 8790 was only touched by one GET (it answered the SPA page,
having no routing API). 5 model calls were made (1 chat, 4 from one reply test route).

| # | Item | Result |
|---|---|---|
| 0 | Migration 0045 on the copy (`user_version` 44 to 45, pre-migration backup made) | PASS |
| 1 | Read: all 12 jobs with steps, state, quota, ledger counts. reply, quote and check match the owner's toml (Relay + Gemini only, no glm) | PASS |
| 2 | Change: reorder `chat` (rev 1, override). Hot reload: "hi" on Auto was served by `gemini:gemini-3.1-flash-lite`, the new first step | PASS |
| 3 | Refusals, all 422 with the rule named, revision unchanged: judge+glm (`judge_local`), check = only a writer's model (`no_checker`, for sonnet and for gemini-3.5-flash), duplicate, private_chat with a cloud model (`locked`, `private_on...`), empty (`empty`), unknown model (`unknown`), unknown job (serde 422), `other` with a cloud model. Stale base_revision gives 409 | PASS |
| 4 | Local off: glm stays listed but state `off`, `needs_local` true on private_chat, learn, other; pinning glm in chat gives "no provider can take this request: the local model is off". Off then on restored the exact routes and sources | PASS |
| 5 | Reset (DELETE job) returns to the file route; undo restored routes and sources exactly, with a new revision whose `after` equals the old `before`; undoing an old revision (1) works, unknown revision gives 404 | PASS |
| 6 | Presets: preview writes nothing; apply (`preset:free_first`) is one revision with the source recorded and one undo. Best quality on post and shiplog: unchanged, "no post bake-off yet, so these models are unmeasured". no_local with "all" answers `local_off: true, stops: [private_chat, other]` | PASS |
| 7 | Suggestions: 3, all built from the ledger (sonnet 11 of 15 chat calls down; gemini-3.5-flash 12 of 20 check calls failed; the check-leads warning). Counts match `provider_calls`. No scores shown. `model_scores` holds only the 5 seeded reply scores | PASS |
| 8 | Test route on `reply`: sonnet, Flash, Flash-Lite 3.1 and 3.5 answered "ok" (0.7 to 3.1 s); Neon not called ("each test opens a real Gemini web chat"). `autopilot_log`, `drafts` and `posts` row counts unchanged | PASS |
| 9 | Restart: revision 15, local_off, routes and sources identical, history kept, no boot notes | PASS |
| 10 | Phone vs show: a request with a Cloudflare header and no session fails closed (503, job engine down) for GET and PUT. A paired-phone or show session needs the job engine, so it was not checked live. `a_show_session_may_change_routes_and_a_phone_may_not` in `remote.rs` tests exists (not run: no cargo build allowed) | PASS (live: fail closed only) |
| UI | `npx tsc --noEmit` exit 0; `node --test ui/tests/` 23 of 23 pass (junction to the main node_modules, removed). Live UI check skipped as agreed | PASS |

## Findings

1. Minor: the preset "Best quality" uses the reply bake-off scores for `quote` too ("already in score order").
   Probably intended (same writing), but it is a score applied to another job. State it in the UI.
2. Minor: the `no_violation` wording for check says "writes replies" even when the named writer is the
   post writer (check = [gemini-3.5-flash]); the message is about the reply job only.
3. Note: the source field of a PUT only accepts `manual`, `preset:<id>`, `suggestion:<kind>`; an
   arbitrary string gives 400 (by design).
4. Note: `/api/routing` is in the show-session allowlist (`remote.rs`), so a show session may change
   routes; the phone may not (per the test name). Confirm that is wanted.
5. Note: the live process at 8790 does not have the routing API, so the UI cannot show the page until
   the deploy.

No bugs of high or medium severity found.
