# Harness

A local AI workbench, starting with one job: growing an X account with posts and replies that are
worth reading. Rust does the work; a React UI in your portfolio's style sits on top.

## Run it

Requirements: Rust (stable), Node 22+, a model server, and Applyer's API on `:8787` with the
browser extension connected (it is how the harness reads X and searches the web).

```sh
cd ui && npm install && npm run build   # builds the UI into web/dist
cd .. && cargo run --release            # serves http://127.0.0.1:8790
```

Start the local model from Applyer (Settings, or `POST /v1/local/start {"preset":"glm"}`). To use
Groq instead, set `base_url = "https://api.groq.com/openai/v1"`, `api_key_env = "GROQ_API_KEY"` and
`thinking = true` in `harness.toml`, and export the key.

Checks, as CI would run them:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd ui && npm run build
```

## What runs

| Loop | Default | What it does |
|---|---|---|
| News | every 30–240 min per source | RSS/Atom feeds and Hacker News into `stories`; duplicates across sources join one story; items older than 72 h are ignored |
| Engine | every 45 min | Drafts the best unhandled story. One at a time: back-to-back local generation overheats this laptop's GPU |
| Own profile | every 6 h | Reads your profile through the extension; each read is a snapshot, so posts get view curves |

Screens: **Today** (what to do next), **Studio** (stories → drafts → approve → open in X),
**Replies** (paste a post, get three replies worth sending), **Analytics** (your posts), and a chat
dock with tools (`x_read_timeline`, `web_search`, `save_draft`). Ctrl+K opens the command palette.

## How a post is made

`crates/core/src/engine/pipeline.rs`, one story at a time:

1. **Material**: headlines and summaries of every source on the story, plus the article's paragraphs.
2. **Write**: four versions in different formats (`prompts/writer.md`): reaction, contrast,
   discovery, take, recognition, question. The prompt carries the measured patterns from the
   research in `Desktop/x-post-lab`, high-performing examples, and the voice card.
3. **House rules in code** (`engine/checks.rs`): length, banned clichés, no hashtags, emoji or
   links, no lecture-style advice, at least one concrete detail shared with the source, and no
   number the source does not contain. The "personal brand" post is a permanent failing test.
4. **Review** (`prompts/reviewer.md`): hook, specificity, voice, replyability, grounding, media.
   Grounding and specificity are gates. Hook and replyability weigh most because X ranks on
   predicted replies, quotes and shares.
5. **Retry or revise**: if nothing scores 6.5+, a second round is told exactly why the first failed.
   The best survivor gets the reviewer's fix applied once.
6. **Media**: a GIF is kept only if it is on the curated list in `prompts/gifs.tsv` and the reviewer
   rates it 8+ for this joke. Otherwise the post goes out as text.

Drafts are stored as `proposed`. Nothing posts by itself: `ApprovedDraft` can only be created by
`Store::approved_draft`, the model has no approve or publish tool, and "Open in X" opens X's own
compose window with the text filled in. X's rules on automation, and the Original Content Rewards
exclusion of automated posts, are why this line is in the types and not in a setting.

## Layout

```
crates/core     model client, agent loop, context rendering, tools, engine, SQLite store
crates/server   config, HTTP routes (axum), background loops
ui              React 19 + Vite, built into web/dist
harness.toml    configuration; secrets only by environment variable name
```
