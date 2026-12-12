# Runbook: start everything, resume work

## The four programs

| Program | Folder | Start | Check |
|---|---|---|---|
| Job engine (also starts GLM and talks to Comma) | `C:\coding\asterick\jobs` | `npx -y pnpm@11.25.0 --filter @applyer/api dev` | http://127.0.0.1:8787/health |
| Asterick | `C:\coding\asterick` | `.\target\release\asterick.exe` | http://127.0.0.1:8790 |
| Relay (Claude) | `C:\coding\relay` | `.\target\release\relay.exe relay.toml` | http://127.0.0.1:8799/usage |
| GLM (local model) | started by the job engine | Settings → System → Start, or `curl -X POST http://127.0.0.1:8787/v1/local/start -H "x-asterick: 1" -H "content-type: application/json" -d "{\"preset\":\"glm\"}"` | http://127.0.0.1:8080/health |

Start them in that order, each in its own terminal. Keys are read from the Windows user environment, so nothing else is needed.
Chrome must be open with the Comma extension; WhatsApp Web and X should stay logged in.

## Auto restart

The "Asterick" scheduled task runs `ops\supervise.ps1` hidden at every logon. Every 30 seconds it starts
whichever of the job engine, Asterick and Relay is down, and asks the job engine to start GLM (the
engine refuses when memory is short, so it never fights the watchdog). Logs go to `data\logs\`.
- Install or reinstall: `powershell -ExecutionPolicy Bypass -File ops\install-autostart.ps1`
- Remove: `Unregister-ScheduledTask -TaskName Asterick -Confirm:$false`
- **Before rebuilding asterick.exe or relay.exe**, create `data\supervisor.pause` (otherwise it restarts the
  old binary and locks the file), stop the program, build, then delete the pause file.

## After a Claude usage limit resets

The programs above keep running on their own; a limit only pauses the agents.
- In the same Claude Code session: type `continue`. Paused builders are resumed where they stopped.
- In a new session: say "resume the Asterick work". The state is in docs/design/backlog.md, the design notes, and Claude's memory (Vider status, autopilot decisions).

## If something looks wrong

- Screen frozen or blank: reload the tab. If it keeps happening, restart Asterick.
- GLM off: start it as above (the watchdog stops it when memory runs low).
- Comma not answering: chrome://extensions → Comma → reload.
- New chat exports: drop them in `C:\coding\asterick\data\voice-imports\`; Setup → Your voice → "Read the folder now", or wait 10 minutes.
