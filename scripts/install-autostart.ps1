#requires -version 5
# One-time, UNELEVATED. Registers a per-user logon task that runs
# host-launcher.ps1 hidden at every interactive logon. Falls back to a
# shell:startup shortcut if task registration is blocked by policy. No admin.

$ErrorActionPreference = 'Stop'
$Repo     = Split-Path -Parent $PSScriptRoot
$Launcher = Join-Path $PSScriptRoot 'host-launcher.ps1'
$PwshExe  = (Get-Command powershell.exe).Source
$TaskArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Launcher`""
$TaskName = 'codexdeck-host'

try {
  $action  = New-ScheduledTaskAction -Execute $PwshExe -Argument $TaskArgs -WorkingDirectory $Repo

  # TWO triggers:
  #  1. at logon  — start promptly when you sign in.
  #  2. every 5 minutes, forever — the self-healing one. A logon-only trigger
  #     means that if the supervisor ever dies (Task Scheduler stopping it, a
  #     stray kill, anything) nothing restarts it until the next interactive
  #     logon, which on a machine that stays signed in can be days.
  # Note the repetition MUST live on its own trigger, not on the logon trigger:
  # repetition only starts when its trigger fires, so a repetition hung off the
  # logon trigger never runs for an already-signed-in session (verified).
  # Re-triggering is harmless: MultipleInstances=IgnoreNew drops the start while
  # it is already running, the supervisor holds a single-instance mutex, and a
  # duplicate host would exit cleanly on EADDRINUSE anyway.
  $trigLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $trigLogon.Delay = 'PT5S'
  # No -RepetitionDuration: omitting it means "repeat indefinitely".
  # ([TimeSpan]::MaxValue is rejected by the task XML schema as out of range.)
  $trigRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date) `
      -RepetitionInterval (New-TimeSpan -Minutes 5)
  $trigger = @($trigLogon, $trigRepeat)

  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
      -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
      -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  # Never let the idle state stop us: the default StopOnIdleEnd=$true tells Task
  # Scheduler to kill a running task when the machine stops being idle, and with
  # RestartOnIdle=$false it is never brought back.
  $settings.IdleSettings.StopOnIdleEnd = $false
  $settings.IdleSettings.RestartOnIdle = $false

  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
      -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
      -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "Registered logon task '$TaskName' (unelevated): starts at login, self-heals every 5 min."
} catch {
  Write-Warning "Task registration failed ($($_.Exception.Message)); falling back to a Startup-folder shortcut."
  $startup = [Environment]::GetFolderPath('Startup')
  $lnkPath = Join-Path $startup 'codexdeck-host.lnk'
  $ws  = New-Object -ComObject WScript.Shell
  $lnk = $ws.CreateShortcut($lnkPath)
  $lnk.TargetPath       = $PwshExe
  $lnk.Arguments        = $TaskArgs
  $lnk.WorkingDirectory = $Repo
  $lnk.WindowStyle      = 7   # minimized
  $lnk.Save()
  Write-Host "Created Startup shortcut: $lnkPath"
}

Write-Host "Log: $env:LOCALAPPDATA\codexdeck\logs\host.log"
Write-Host "Start it now without logging off:"
Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File `"$Launcher`""
Write-Host "That is the whole setup - no administrator step is required."
