#!/usr/bin/env bash
# Post-deploy PASS/FAIL checks for Neon direct. Exit 1 on any FAIL.
# Usage: scripts/neon/live-check.sh [--skip-gemini] [--asterick http://127.0.0.1:8790] [--bridge http://127.0.0.1:8787]
#   --skip-gemini runs only the checks that send no prompt (status, chat delete, routing migration).
# Checks that send prompts: direct stream (1), cancel mid-stream (1), Asterick Neon chat (1).
exec python -I "$(dirname "$0")/neon_check.py" "$@"
