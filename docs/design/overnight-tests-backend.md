# Backend mechanical test results

Branch feat/x-pipeline-review. Run date 2026-12-13. No source code edited. The live database was only read (VACUUM INTO). No server was started and the new binary was not run.

## 1. Clippy and tests

`cargo clippy --workspace --all-targets -j 2 -- -D warnings`: exit 0, no warnings.

```
    Checking reqwest v0.12.28
    Checking asterick-core v0.1.0 (C:\coding\asterick\crates\core)
    Checking wmi v0.18.4
    Checking wiremock v0.6.5
    Checking asterick-server v0.1.0 (C:\coding\asterick\crates\server)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 19.55s
```

`cargo test --workspace -j 2`: exit 0.

```
test result: ok. 477 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 84.91s
test result: ok. 27 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 18.54s
test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
   Doc-tests asterick_core

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
```

## 2. Release build

`cargo build --release -j 2 --target-dir target-night`: exit 0.

```
   Compiling asterick-server v0.1.0 (C:\coding\asterick\crates\server)
    Finished `release` profile [optimized] target(s) in 3m 06s
```

Exe: `C:\coding\asterick\target-night\release\asterick.exe` (25,019,392 bytes). The running server's exe under `target\` was not touched.

## 3. Migration check on a copy

Copy: `C:\coding\asterick\data\test-night\copy.sqlite` (VACUUM INTO from data/asterick.sqlite).
Migration applied by `data\test-night\migrate.py`: checked `pragma user_version` = 37, ran `0038_autopilot_safety.sql`, set user_version = 38, in one transaction. Output: `migrated`.

| table | before | after |
|---|---|---|
| autopilot_log | 61 | 61 |
| niche_authors | 96 | 96 |
| x_searches | 6 | 6 |
| reply_candidates | 238 | 238 |
| drafts | 99 | 99 |
| rules | 40 | 40 |
| story_signals | 0 | 0 |
| voice_corpus | 44374 | 44374 |
| posts | 1530 | 1530 |

user_version: 37 before, 38 after. New columns present: `niche_authors.auto_reply`, `x_searches.auto_reply`, `reply_candidates.via_search`.

`auto_reply = 1` authors (14): _avichawla, alexocheema, awnihannun, cocktailpeanut, ivanfioravanti, Prince_Canuma, Saboo_Shubham_, sahill_og, TheAhmadOsman, theankurtyagi, TheZachMueller, tom_doerr, UberEng, xenovacom.

`auto_reply = 1` searches (5):
- local llm min_faves:20 lang:en
- ollama OR llama.cpp OR mlx min_faves:15 lang:en
- claude code min_faves:30 lang:en
- ai agents min_faves:50 lang:en
- rust lang:en min_faves:20

## 4. Inventory diff (override 2)

Baseline: docs/design/overnight-inventory.md. Checked by `data\test-night\diff.py`.

Routes: inventory 104 (100 production, 4 are test-only rows in app_tests.rs and were excluded). Current production `.route("` strings: 98. Missing production routes: 8. Six routes were added (`/api/authors/{handle}/auto`, `/api/autopilot/limits`, `/api/autopilot/seen`, `/api/autopilot/stop`, `/api/autopilot/{channel}/mode`, `/api/searches/{id}/auto`).

All 8 missing routes are accounted for in overnight-report.md "Cuts":
- `/api/engine/next`: step 3d (`[engine]` and `/api/engine/next` named).
- `/api/shiplog/remix`: step 3a (remix task and 2 routes).
- `/api/learning/formats`: step 3a (formats.rs and 2 routes).
- `/api/voice/check`: step 3e (voice_check.rs and its route).
- `/api/learning/reviewer`, `/api/learning/reviewer/measure`: step 3c (the reviewer routes).
- `/api/learning/ledger`, `/api/learning/sync/settings`: step 3b ("2 routes"). The report does not name these two paths, so this link is inferred from the count and from `learning.auto` and `learning.every_minutes` being unread. Weakest link in the check.

Toml keys: 120 inventory paths. Leaf-name check only (weak): 3 leaves not found in code, all in the report's "Removed keys": `engine.draft_every_minutes`, `ship_log.home_feed`, `ship_log.remix_every_hours`. Nested keys were not compared one by one, so a missing nested key that shares a leaf name with a live key would not show up.

Settings keys: 14 inventory keys. 4 missing from code, all accounted for: `home_feed_state` (step 3a, engine/home.rs removed), `remix_last_at` (remix task, step 3a), `learning.studied_at` (study step, step 3b), `learning.every_minutes` (report: row now unread).

Result: no unaccounted missing items. The two weak links above (ledger and sync/settings route names) should be named in overnight-report.md.

Not committed: docs/design/overnight-report.md was already modified in the working tree before this run and was left alone.
