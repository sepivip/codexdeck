#requires -version 5
# codexdeck host supervisor - UNELEVATED, runs at every interactive logon.
# Starts the headless host (USB/IP server on 127.0.0.1:3240 + AKP03E bridge) and
# restarts it on crash with exponential backoff. Single-instance guarded so a
# second logon / task re-trigger cannot double-bind TCP 3240. It never elevates.
# The host attaches the virtual device itself (see apps/host/src/ensure-attached.ts).

$ErrorActionPreference = 'Stop'

$Repo    = Split-Path -Parent $PSScriptRoot          # ...\codexdeck
$HostDir = Join-Path $Repo 'apps\host'
$Entry   = 'src\host.ts'                             # relative to $HostDir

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

# No attach logic lives here. The host attaches the virtual device itself from
# its own "server is listening" event (apps/host/src/ensure-attached.ts) — that
# event is the exact precondition for a successful attach, so there is nothing to
# poll for. If an attach fails, the usbip2_ude driver arms its own kernel-side
# retry series; duplicating that in userspace would only fight it.
#
# This supervisor's single job is: keep the host process alive.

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
