# Keeps Asterick's programs running: starts any that are down, every 30 seconds.
# Runs hidden at logon through the "Asterick" scheduled task (ops\install-autostart.ps1).
# Create data\supervisor.pause to stop restarts (for example while rebuilding); delete it to resume.

$root = 'C:\coding\asterick'
$logs = Join-Path $root 'data\logs'
$pause = Join-Path $root 'data\supervisor.pause'
New-Item -ItemType Directory -Force $logs | Out-Null

function Test-Up([string]$url) {
    try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5 | Out-Null; return $true }
    catch { return [bool]$_.Exception.Response }   # any HTTP answer means it is running
}

function Start-Hidden([string]$name, [string]$dir, [string]$file, [string]$arguments) {
    $log = Join-Path $logs "$name.log"
    Add-Content $log "$(Get-Date -Format s) starting $name"
    Start-Process -FilePath $file -ArgumentList $arguments -WorkingDirectory $dir -WindowStyle Hidden `
        -RedirectStandardOutput $log -RedirectStandardError (Join-Path $logs "$name.err.log")
}

while ($true) {
    if (-not (Test-Path $pause)) {
        if (-not (Test-Up 'http://127.0.0.1:8787/health')) {
            Start-Hidden 'jobs' (Join-Path $root 'jobs') 'cmd.exe' '/c npx -y pnpm@11.25.0 --filter @applyer/api dev'
            Start-Sleep 20
        }
        if (-not (Test-Up 'http://127.0.0.1:8790/')) {
            Start-Hidden 'asterick' $root (Join-Path $root 'target\release\asterick.exe') ''
        }
        if (-not (Test-Up 'http://127.0.0.1:8799/usage')) {
            Start-Hidden 'relay' 'C:\coding\relay' 'C:\coding\relay\target\release\relay.exe' 'relay.toml'
        }
        # GLM: ask the job engine to start it; the engine refuses when memory is short, so this
        # never fights the watchdog.
        if ((Test-Up 'http://127.0.0.1:8787/health') -and -not (Test-Up 'http://127.0.0.1:8080/health')) {
            try {
                Invoke-RestMethod -Method Post 'http://127.0.0.1:8787/v1/local/start' -Headers @{ 'x-asterick' = '1' } `
                    -ContentType 'application/json' -Body '{"preset":"glm"}' -TimeoutSec 120 | Out-Null
            } catch { }
        }
    }
    Start-Sleep 30
}
