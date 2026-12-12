# Runbook: start everything, resume work

## The four programs

| Program | Folder | Start | Check |
|---|---|---|---|
| Job engine (also starts GLM and talks to Comma) | `C:\coding\asterick\jobs` | `npx -y pnpm@11.25.0 --filter @asterick/api dev` | http://127.0.0.1:8787/health |
| Asterick | `C:\coding\asterick` | `.\target\release\asterick.exe` | http://127.0.0.1:8790 |
| Relay (Claude) | `C:\coding\relay` | `.\target\release\relay.exe relay.toml` | http://127.0.0.1:8799/usage |
| GLM (local model) | started by the job engine | Settings → System → Start, or `curl -X POST http://127.0.0.1:8787/v1/local/start -H "x-asterick: 1" -H "content-type: application/json" -d "{\"preset\":\"glm\"}"` | http://127.0.0.1:8080/health |

Start them in that order, each in its own terminal. Keys are read from the Windows user environment, so nothing else is needed.
Chrome must be open with the Comma extension; WhatsApp Web and X should stay logged in.

## After a Claude usage limit resets

The programs above keep running on their own; a limit only pauses the agents.
- In the same Claude Code session: type `continue`. Paused builders are resumed where they stopped.
- In a new session: say "resume the Asterick work". The state is in docs/design/backlog.md, the design notes, and Claude's memory (Vider status, autopilot decisions).

## If something looks wrong

- Screen frozen or blank: reload the tab. If it keeps happening, restart Asterick.
- GLM off: start it as above (the watchdog stops it when memory runs low).
- Comma not answering: chrome://extensions → Comma → reload.
- New chat exports: drop them in `C:\coding\asterick\data\voice-imports\`; Setup → Your voice → "Read the folder now", or wait 10 minutes.

## Switching to the new build (13 Dec 2026)

The new binary and the new `asterick.toml` move together: the old `asterick.exe` refuses the new toml. Do not build the UI while the old exe is still running.

1. Back up the database: copy `C:\coding\asterick\data\asterick.sqlite` (and its `-wal` file, if any) to a safe folder, with the old exe stopped.
2. Stop the old `asterick.exe`.
3. `cd ui && npm install && npm run build`
4. `cargo build --release -j 2`, or copy `target-night\release\asterick.exe` over `target\release\asterick.exe`.
5. Start the new binary with the new `asterick.toml`: `.\target\release\asterick.exe`.
6. It backs itself up (`asterick-pre-0038-...`) and migrates to version 38. It refuses to migrate if the backup fails.
7. Open X Manager. The header pill must show Replies Off, Posts Off and Dry run off.
8. To start, switch Replies to Draft first and read what it writes. Use Auto only later; it asks first, and it replies only under accounts flagged Auto (searches are off by default).

### Rolling back

Stop the new exe, then put the old exe back, restore the old toml with `git checkout main -- asterick.toml`, and restore the pre-0038 backup over `data\asterick.sqlite`. The old exe cannot be started with the new toml, and the new database (version 38) is not meant for it, so use the backup.
