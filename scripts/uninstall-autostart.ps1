#requires -version 5
# Teardown. Removes the logon task / Startup shortcut, stops the host and its
# supervisor, detaches the virtual device, and clears any leftover boot-time
# stash left by older versions. Entirely unelevated - nothing here needs admin.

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

# 3) Stop the SUPERVISOR first (else its restart loop relaunches the host, and
#    its attach watchdog re-attaches the device). Kill the supervisor's child
#    processes too — the watchdog runs as a PowerShell job child.
$supervisors = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -match 'host-launcher\.ps1' -and $_.ProcessId -ne $PID })
foreach ($s in $supervisors) {
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$($s.ProcessId)" -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }   # watchdog job runner
  Stop-Process -Id $s.ProcessId -Force
}
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'host\.ts' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Write-Host 'Stopped the supervisor, its attach watchdog, and any running host process.'

# 4) Detach the virtual device and clear any leftover boot-time stash. None of
#    this needs elevation: usbip-win2 gives its VHCI device object a World
#    read/write ACE, so attach/detach/port/--stash all work as a normal user.
#    (Older codexdeck versions asked for an elevated "stash" step; clearing it
#    here keeps upgraders from having a stale entry retrying at every boot.)
$usbip = 'C:\Program Files\USBip\usbip.exe'
if (Test-Path $usbip) {
  & $usbip attach --stop-all 2>&1 | Out-Null   # cancel in-kernel retry series
  & $usbip detach -a 2>&1 | Out-Null           # drop attached devices
  & $usbip port --stash 2>&1 | Out-Null        # re-snapshot with nothing attached = empty stash
  Write-Host 'Detached the virtual Codex Micro and cleared the boot-time stash.'
}

Write-Host ''
Write-Host 'Autostart removed. Nothing elevated is required.'
