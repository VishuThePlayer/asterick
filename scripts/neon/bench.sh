#!/usr/bin/env bash
# Neon latency benchmark. Sends N short prompts (default 5, max 10) to Gemini web, so it uses the shared
# hourly cap (20/h, 40/day). Not for casual runs.
# Usage: scripts/neon/bench.sh --path relay|direct [--n 5] [--gap 30] [--thinking low] [--yes]
#   relay  = Relay 127.0.0.1:8799 /v1/chat/completions, model gemini-web:Neon (non-stream)
#   direct = bridge POST 127.0.0.1:8787/v1/gemini/chat, SSE, header x-asterick: 1 (needs the new route)
# Output: median / p90 / first-delta, CSV in C:\coding\_scratch\neon-bench-<path>-<time>.csv
exec python -I "$(dirname "$0")/neon_bench.py" "$@"
