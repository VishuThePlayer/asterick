# Registers the "Asterick" scheduled task: runs ops\supervise.ps1 hidden at every logon, and
# restarts it if it ever stops. Run once: powershell -ExecutionPolicy Bypass -File ops\install-autostart.ps1
# Remove with: Unregister-ScheduledTask -TaskName Asterick -Confirm:$false

$script = 'C:\coding\asterick\ops\supervise.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Asterick' -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Keeps Asterick, its job engine, Relay and GLM running' -Force -ErrorAction Stop | Out-Null
Start-ScheduledTask -TaskName 'Asterick' -ErrorAction Stop
Write-Output 'Asterick autostart installed and started.'
