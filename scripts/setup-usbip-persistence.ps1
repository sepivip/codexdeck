#requires -version 5
#requires -RunAsAdministrator
# One-time ELEVATED setup of reboot persistence - the ONLY step that needs admin.
# ORDER: the UNELEVATED host must already be LISTENING on 127.0.0.1:3240 (log in,
# or run scripts\host-launcher.ps1) BEFORE running this, because `port --stash`
# snapshots whatever is attached right now.
#
#   -Tune   also write ReattachFirstDelay/ReattachMaxAttempts registry tuning.
#           OFF by default: those key names/units are documented by the
#           usbip-win2 wiki but were NOT verified against this build, so we do not
#           write them unless you ask. The stash persistence works without them;
#           the defaults just mean a ~30s first-retry window and a 20-attempt cap.
param([switch]$Tune)

$ErrorActionPreference = 'Stop'
$Usbip = 'C:\Program Files\USBip\usbip.exe'
if (-not (Test-Path $Usbip)) { throw "usbip.exe not found at $Usbip (install usbip-win2 first)." }

# 1) Require the server to be listening (attach races/fails otherwise).
$deadline = (Get-Date).AddSeconds(30)
while (-not (Test-NetConnection 127.0.0.1 -Port 3240 -InformationLevel Quiet -WarningAction SilentlyContinue)) {
  if ((Get-Date) -gt $deadline) {
    throw 'Host not listening on 127.0.0.1:3240. Start it UNELEVATED first (log in, or run scripts\host-launcher.ps1), then re-run this.'
  }
  Start-Sleep -Seconds 1
}

# 2) Attach now so Windows enumerates \?HID#VID_303A&PID_8360 - UNLESS it is
#    already attached (e.g. a running session), which would create a second,
#    duplicate virtual deck. `port --stash` then snapshots whatever is imported.
$ports = & $Usbip port 2>&1 | Out-String
if ($ports -match '303a:8360') {
  Write-Host 'Virtual Codex Micro already attached; skipping attach.'
} else {
  & $Usbip attach -r 127.0.0.1 -b 1-1
}

# 3) Snapshot current imports into the driver's persistent stash. The usbip2_ude
#    driver re-attaches these on every driver load (i.e. every boot).
& $Usbip port --stash

# 4) Verify.
Write-Host '--- usbip list --stashed ---'
& $Usbip list --stashed

# 5) Optional tuning (persists across reboot). Shrinks the post-boot dark window
#    (default first retry ~30s) and removes the 20-attempt give-up cap so a
#    late-starting logon server is still caught. Opt-in via -Tune because the
#    exact key names/units are unverified on this build (if wrong they are
#    ignored, and the defaults - which already work - apply).
if ($Tune) {
  $k = 'HKLM:\SYSTEM\CurrentControlSet\Services\usbip2_ude\Parameters'
  New-Item -Path $k -Force | Out-Null
  New-ItemProperty -Path $k -Name ReattachFirstDelay  -Value 2      -PropertyType DWord -Force | Out-Null
  New-ItemProperty -Path $k -Name ReattachMaxAttempts -Value 100000 -PropertyType DWord -Force | Out-Null
  Write-Host 'Applied reattach tuning (ReattachFirstDelay=2s, ReattachMaxAttempts=100000).'
} else {
  Write-Host 'Skipped reattach tuning (pass -Tune to enable; defaults ~30s first retry, 20 attempts).'
}

Write-Host ''
Write-Host 'Persistence set. The virtual Codex Micro will re-attach on every boot.'
Write-Host 'Teardown (elevated):'
Write-Host '  & "C:\Program Files\USBip\usbip.exe" attach --stop-all'
Write-Host '  & "C:\Program Files\USBip\usbip.exe" detach -a'
Write-Host '  & "C:\Program Files\USBip\usbip.exe" port --stash   # re-snapshot with nothing attached = clears the stash'
