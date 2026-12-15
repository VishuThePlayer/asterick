# Table drop list (doc only, 2026-12-15)

For a later migration, not tonight (the plan said drop no tables). Counts are from the live database opened read-only on 2026-12-15 (version 51). "Readers" means Rust code outside the migration list. The next free migration number is 0054 (0052 is reserved for the AI Studio cutover, 0053 is `0053_dead_config.sql`); take the number free at the time.

## Safe to drop: nothing in the code reads or writes them

| Table | Rows | Made by | Why it is dead |
|---|---|---|---|
| `reviewer_runs` | 7 | 0028 learner v3 | The reviewer (the `judge` route and its calibration runs) is gone. The seven rows are old measurements of the `judge route` (2026-12-12). |
| `voice_checks` | 0 | 0030 voice corpus | No query names it. |
| `backlog_episodes` | 2 | 0017 projects | No query names it; the backlog posts are gone. |
| `backlog_runs` | 3 | 0017 projects | Same; the three rows are from 2026-12-12. |

Drop their indexes with them (`backlog_runs_started`; read the migrations for the rest). Back up first (the migration runner already copies the database before a pending migration).

## Keep for now: read or written, but nearly always empty

| Table | Rows | Note |
|---|---|---|
| `story_verdicts` | 0 | Written only by the news pipeline (`engine/pipeline.rs`), read by `store/bip.rs`. The project pipeline never writes it, so it is empty for ship-log stories (see item 8 in the decisions doc). Drop only if the news pipeline's verdict view goes. |
| `story_signals` | 0 | Written and read in `store/retries.rs`. |
| `build_notes` | 0 | Read and written in `store/projects.rs`. |
| `x_relations` | 0 | Read in the author queries (follows-me); fills when he marks accounts. |
| `voice_deleted` | 0 | `store/corpus.rs`. |
| `chat_caps` | 0 | Used by the chat picker and the router. |
| `remix_formats` | 2 | One reader in `store/made.rs`. |

## Rows, not tables (after the 0053 cuts)

- `route_overrides` rows for task `judge`, and the settings rows `learning.auto`, `learning.every_minutes`, `home_feed_state`: removed by 0053.
- Settings rows with no reader, not in 0053 (not asked for): `remix_last_at`, `learning.studied_at`.
- `model_scores`: only `reply` rows exist (6); the `judge` score kind has no code path any more.
- The `learn` route: still defaulted in `providers/config.rs` and rule-tested, but nothing issues a request with `Purpose::Learn`. Remove it the way `judge` was, in its own change (a saved `learn` route needs the same small migration).
