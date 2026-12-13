# Growth pack live test (G1-G4), main b87be23, 2026-12-13

Setup: release binary `target-wo/release/asterick.exe`, test instance on 127.0.0.1:8791, config `data/test-chat/g.toml`, fresh `VACUUM INTO` copy `data/test-chat/g.sqlite`, UI built to `data/test-chat/webg`, dry_run = true, Comma at 127.0.0.1:9 (closed). Migration ran: `x_relations` (G2) exists in the copy. Model calls: 8 provider calls for the draft and the reply (3 Gemini Flash-Lite writer calls, 1 Nemotron rate-limited, Sonnet and gpt-oss reviewer calls, then Sonnet reply writer and gpt-oss check). Live 8790 untouched, nothing posted; server stopped by PID (17776).

## G1: PASS
Story 2891 (Vider: 19 commits, 28516 lines added, "fingerprint now covers every frame (1 s for all scenes)"), drafted with `POST /api/engine/stories/2891` (what "Draft a post" calls). Every version's notes list the first lines offered and the pick; some lines were dropped by code ("too heavy to read at a glance", "not one breath"), so offered + dropped = 5 per version.

Best version (round 2, slot 1, "number"), 4 offered + 1 dropped, reviewer picked 1:
- 0. 1 s to fingerprint every frame of all my scenes, and every old hash is gone
- 1. Hashing every frame of all my scenes takes 1 s  (PICKED, 10 words)
- 2. 1 s buys every frame in the fingerprint, then the hashes break
- 3. Skipping frames in your hash makes no sense at 1 s
- dropped, not one breath: All my scenes, every frame, fingerprinted in 1 s

Pick: 10 words, no rounded number, the only number ("1 s") is in the facts. Round 1 slot 1 shows the undo path: the reviewer picked line 3 but the swapped post failed a check, so it kept line 0.
Full text: "Hashing every frame of all my scenes takes 1 s / wider coverage meant rewriting each stored one in vider, my engine that turns a short scene description into an animated GIF". Marks: hook 7, specificity 9, voice 6, shareability 7, total 7.35; verdict failed the 8.5 project bar (nothing goes out, as designed).
Caveat: the line reads "hashing takes 1 s" where the fact says the fingerprint covers every frame in 1 s for all scenes; close, slightly loose.

## G3: PASS
Same version: `sent to: performance engineers interested in fingerprinting speed`, shareability 7. The versions that named nobody ("sent to: nobody named, so shareability is capped at 3") were scored shareability 3 (ids 7, 9, 12), so the cap works.

## G4: PASS
Pasting the URL fails as expected with Comma closed (`browser bridge unreachable`). Instead, stored growth post by @dramaricic (2131837311298240641, "most X growth advice is written for people with no day job... 5-7 times a day") was made a candidate in the DB copy and `POST /api/replies/candidates/{id}/suggest` run. Task 287 result, 3 options, all verdicts fits/sensible/spelling true, `unsupported: null`:
- reaction: "7 posts a day with 3 hours commute, when are you sleeping brah"
- add (ranking fact): "In X's code each extra post from you in the same feed counts half, so maybe all 7 aren't needed lol"  (matches the notes line "each further post by the same author in one feed counts half"; judge did not flag it)
- question: "Are you writing these in the commute or scheduling them all before work ?"

Non-growth gets no notes: unit test `engine::reply::tests::a_growth_post_gets_the_ranking_notes_and_a_stove_post_does_not`, run now, passes.

## G2: PASS
`PUT /api/authors/linnyluv4/follows {"on":true}` returned 204. `GET /api/replies/candidates` before: Kalshi, AshCrypto, _avichawla, dftyuon, linnyluv4 (last); after: linnyluv4 first with `follows_me: true`. Puppeteer on /x/today (`data/test-chat/g2-today.png`) shows "follows you" beside @linnyluv4. Auto-reply unchanged: on a listed author (xenovacom) follows on then off left `auto_reply` True both times (linnyluv4 is not a watched author, so it has no auto flag to change).

## Scores (honest, 1-10)
- Post (Vider hash post): hook 6, voice 5. The hook is exact and short but flat; the second line carries a stiff product intro ("my engine that turns a short scene description into an animated GIF") that Vitthal would not type.
- Best reply (the "each extra post counts half" one): hook 7, voice 7. Casual, specific, one real fact, and the trailing "lol" fits; it is slightly lecturing for a stranger's post.
