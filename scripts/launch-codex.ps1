#requires -version 5
[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$PipeName = "codex-micro-vhid"
)
$ErrorActionPreference = "Stop"

# This script lives in <repo>\scripts.
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Preload  = Join-Path $RepoRoot "shim\preload.cjs"
if (-not (Test-Path $Preload)) { throw "preload not found at $Preload (run from the codexdeck repo)" }

# Resolve the Codex app exe via its MSIX package (survives version bumps).
$pkg = Get-AppxPackage -Name "OpenAI.Codex" | Select-Object -First 1
if (-not $pkg) { throw "OpenAI.Codex package not found. Is the Codex desktop app installed?" }
$Exe = Join-Path $pkg.InstallLocation "app\ChatGPT.exe"
if (-not (Test-Path $Exe)) { throw "ChatGPT.exe not found at $Exe" }

$Pipe    = "\\.\pipe\$PipeName"
$ShimLog = Join-Path $RepoRoot "shim.log"

# NODE_OPTIONS quoting footgun — this cost us a failed spike run. Node treats "\"
# as an ESCAPE character inside a quoted value, so --require "C:\a\b.cjs" resolves
# to "C:ab.cjs" -> MODULE_NOT_FOUND -> Node exits 1 -> the Electron app dies at
# startup with no log and no window. Dropping the quotes fixes backslashes but
# breaks any path containing a space. Forward slashes satisfy both (Node accepts
# them on Windows), so: keep the quotes, convert the separators.
$PreloadArg  = $Preload.Replace([char]92, [char]47)
$NodeOptions = "--require `"$PreloadArg`""

Write-Host "Codex exe    : $Exe"
Write-Host "preload      : $Preload"
Write-Host "NODE_OPTIONS : $NodeOptions"
Write-Host "pipe         : $Pipe"
Write-Host "shim log     : $ShimLog"

# Prove the constructed NODE_OPTIONS actually loads the shim BEFORE using it to
# launch anything. A malformed value makes Node exit non-zero at startup, which
# silently kills the app — printing the value (as this script used to) is not
# evidence that it works.
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $prevNodeOptions = $env:NODE_OPTIONS
  $env:NODE_OPTIONS = $NodeOptions
  & node -e "0" 2>&1 | Out-Null
  $injectionOk = ($LASTEXITCODE -eq 0)
  [Environment]::SetEnvironmentVariable('NODE_OPTIONS', $prevNodeOptions, 'Process')
  if (-not $injectionOk) {
    throw "preload check FAILED: node could not load the shim via NODE_OPTIONS ($NodeOptions). Refusing to launch."
  }
  Write-Host "preload check: OK (node loads the shim via NODE_OPTIONS)"
} else {
  Write-Host "preload check: SKIPPED (node not on PATH)"
}

if ($DryRun) {
  Write-Host "DryRun: resolved and verified only. Not closing or launching Codex."
  exit 0
}

# Process-scoped env ONLY — never User/Machine scope (a global NODE_OPTIONS would
# make every node/npm on this machine load the preload).
$env:NODE_OPTIONS         = $NodeOptions
$env:CODEX_MICRO_SOCKET   = $Pipe
$env:CODEX_MICRO_SHIM_LOG = $ShimLog

Write-Host ""
Write-Host "Make sure the bridge is running first:  node bin/bridge.js"
Write-Host "Closing any running Codex..."
Get-Process ChatGPT -ErrorAction SilentlyContinue | ForEach-Object { $null = $_.CloseMainWindow() }
Start-Sleep -Seconds 4
$left = Get-Process ChatGPT -ErrorAction SilentlyContinue
if ($left) { $left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }

Write-Host "Launching Codex with the shim injected..."
Start-Process -FilePath $Exe
Write-Host "Launched. Watch the bridge's capture output for the handshake."
