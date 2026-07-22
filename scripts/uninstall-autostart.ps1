#requires -version 5
# Teardown - UNELEVATED part. Removes the logon task / Startup shortcut and stops
# the running host + supervisor. Prints the ELEVATED commands needed to clear
# reboot persistence (the usbip stash), which an unelevated shell cannot do.

$ErrorActionPreference = 'SilentlyContinue'
$TaskName = 'codexdeck-host'

# 1) Remove the logon task (if present).
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed scheduled task '$TaskName'."
}

# 2) Remove the Startup-folder shortcut fallback (if present).
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'codexdeck-host.lnk'
if (Test-Path $lnk) { Remove-Item $lnk -Force; Write-Host "Removed Startup shortcut: $lnk" }

# 3) Stop the SUPERVISOR first (else its restart loop relaunches the host), then
#    the host process itself.
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -match 'host-launcher\.ps1' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'host\.ts' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Write-Host 'Stopped the supervisor and any running host process.'

Write-Host ''
Write-Host 'Autostart removed. To also clear REBOOT PERSISTENCE, run ELEVATED:'
Write-Host '  & "C:\Program Files\USBip\usbip.exe" attach --stop-all'
Write-Host '  & "C:\Program Files\USBip\usbip.exe" detach -a'
Write-Host '  & "C:\Program Files\USBip\usbip.exe" port --stash   # re-snapshot with nothing attached = clears the stash'
