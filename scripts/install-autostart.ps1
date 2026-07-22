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
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $trigger.Delay = 'PT5S'
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
      -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
      -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
      -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "Registered logon task '$TaskName' (unelevated). It starts at your next login."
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
Write-Host "Next: run scripts\setup-usbip-persistence.ps1 from an ELEVATED shell (one time)."
