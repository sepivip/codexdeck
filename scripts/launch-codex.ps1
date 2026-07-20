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

Write-Host "Codex exe : $Exe"
Write-Host "preload   : $Preload"
Write-Host "pipe      : $Pipe"
Write-Host "shim log  : $ShimLog"

if ($DryRun) {
  Write-Host "DryRun: would set process-scoped NODE_OPTIONS + CODEX_MICRO_SOCKET and launch. Not launching."
  exit 0
}

# Process-scoped env ONLY — never User/Machine scope (a global NODE_OPTIONS would
# make every node/npm on this machine load the preload).
$env:NODE_OPTIONS         = "--require `"$Preload`""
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
