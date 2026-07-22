#requires -version 5
# codexdeck host supervisor - UNELEVATED, runs at every interactive logon.
# Starts the headless host (USB/IP server on 127.0.0.1:3240 + AKP03E bridge) and
# restarts it on crash with exponential backoff. Single-instance guarded so a
# second logon / task re-trigger cannot double-bind TCP 3240. It never elevates
# and never runs `usbip attach` - that persistence is written once by
# setup-usbip-persistence.ps1 and re-applied by the usbip2_ude driver at boot.

$ErrorActionPreference = 'Stop'

$Repo    = Split-Path -Parent $PSScriptRoot          # ...\codexdeck
$HostDir = Join-Path $Repo 'apps\host'
$Entry   = 'src\host.ts'                             # relative to $HostDir
$Usbip   = 'C:\Program Files\USBip\usbip.exe'

# Resolve node: prefer the standard install, fall back to PATH.
$Node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $Node)) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { throw 'node.exe not found (install Node 20.6+ or fix PATH).' }
  $Node = $cmd.Source
}

$LogDir = Join-Path $env:LOCALAPPDATA 'codexdeck\logs'
New-Item -ItemType Directory -Force $LogDir | Out-Null
$Log = Join-Path $LogDir 'host.log'
function Write-Log($m) { '{0} {1}' -f ([datetimeoffset]::Now.ToString('u')), $m | Add-Content -Path $Log }

# Single-instance guard: hold a global mutex for the life of the supervisor.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Global\codexdeck-host-launcher', [ref]$created)
if (-not $created) { Write-Log 'launcher already running -> exit'; return }

Write-Log "supervisor up (repo=$Repo node=$Node)"

# Read-only persistence sanity check. We cannot create the stash (needs admin),
# but we can warn loudly if reboot persistence was never set up.
try {
  if (Test-Path $Usbip) {
    $stashed = & $Usbip list --stashed 2>&1 | Out-String
    if ($stashed -notmatch '1-1') {
      Write-Log 'WARN: usbip stash missing (busid 1-1 not stashed) -> run scripts\setup-usbip-persistence.ps1 ELEVATED once so the virtual Codex Micro survives reboot.'
    }
  }
} catch { Write-Log "stash check skipped: $($_.Exception.Message)" }

Set-Location $HostDir   # cwd = apps\host so the bare `tsx` loader resolves

$delay = 1
while ($true) {
  Write-Log "starting host: node --import tsx $Entry"
  & $Node --import tsx $Entry *>> $Log
  $code = $LASTEXITCODE
  Write-Log "host exited (code=$code); restart in ${delay}s"
  Start-Sleep -Seconds $delay
  if ($code -eq 0) { $delay = 1 } else { $delay = [Math]::Min($delay * 2, 30) }
}
