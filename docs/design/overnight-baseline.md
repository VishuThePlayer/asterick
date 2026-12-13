# Overnight baseline

Run on branch feat/x-pipeline-review, Windows, with no cargo or rustc process running beforehand. Each check ran alone.

## Status

| Check | Command | Result |
|---|---|---|
| Clippy | `cargo clippy --workspace --all-targets -j 2 -- -D warnings` | PASS (exit 0, no warnings) |
| Rust tests | `cargo test --workspace -j 2` | PASS, 523 passed, 0 failed |
| UI typecheck | `cd ui && npx tsc --noEmit` | PASS (exit 0, no output) |
| Comma tests | `cd comma && npx vitest run` | PASS, 17 files, 211 passed, 0 failed |

Rust test counts per crate:
- asterick-core (lib, `crates/core`): 496 passed, 0 failed
- asterick-server (bin `asterick`, `crates/server`): 27 passed, 0 failed
- Doc-tests asterick_core: 0 tests

## Exact tail: clippy

```
    Checking asterick-core v0.1.0 (C:\coding\asterick\crates\core)
    Checking asterick-server v0.1.0 (C:\coding\asterick\crates\server)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 5.57s
```

## Exact tail: cargo test

```
test result: ok. 27 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 19.56s

   Doc-tests asterick_core

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

```

## Exact tail: UI typecheck

```
(no output; exit 0)
```

## Exact tail: comma vitest

```
     ✓ does not take an old answer for the new one  828ms
     ✓ reports an error notice  1644ms

 Test Files  17 passed (17)
      Tests  211 passed (211)
   Start at  23:57:52
   Duration  4.80s (transform 1.83s, setup 0ms, import 5.93s, tests 5.02s, environment 1ms)

```
