# Start the job engine for development without needing pnpm on PATH.
#   powershell -File scripts\dev.ps1
# API: http://127.0.0.1:8787 (Asterick's UI is served by the Rust server on :8790)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
npx --no-install pnpm dev
