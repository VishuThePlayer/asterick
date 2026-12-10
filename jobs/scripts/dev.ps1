# Start the API and the web app for development without needing pnpm on PATH.
#   powershell -File scripts\dev.ps1
# API: http://127.0.0.1:8787   Web: http://localhost:3100
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
npx --no-install pnpm dev
