#requires -Version 5.1
<#
.SYNOPSIS
  One-command rollback of BPND IDE to the newest backup.

.DESCRIPTION
  A thin wrapper around profile-rollback.ps1 for the everyday case:
    - default: restores only the plugin files (built client.js, index.js, src,
      locale) from the newest dev-* backup. It is safe while DSH is running;
      after it, refresh the Harness interface (and restart DSH only if the host
      part changed).
    - -Full: also restores the DSH profile files from the same backup. DSH must
      be closed; the script refuses to touch the profile otherwise.
    - -BackupDir: use a specific dev-* backup instead of the newest one.
    - -RestoreGit: also restore damaged git metadata (-Full only).
    - -Install: run pnpm install in the profile after a full restore (-Full
      only); needed when the restored package.json/lock differ from the
      currently installed profile dependencies.

  The delegated script makes a safety backup and validates every restored
  JavaScript file with node --check.

.EXAMPLE
  powershell -File scripts/rollback.ps1

.EXAMPLE
  powershell -File scripts/rollback.ps1 -Full
#>
[CmdletBinding()]
param(
  [switch]$Full,
  [switch]$Force,
  [switch]$RestoreGit,
  [switch]$Install,
  [string]$BackupDir = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$backupRoot = Join-Path (Split-Path -Parent $repoRoot) '.dev\backup'

if ([string]::IsNullOrWhiteSpace($BackupDir)) {
  if (-not (Test-Path -LiteralPath $backupRoot)) { throw "No backups found in $backupRoot." }
  $latest = @(Get-ChildItem -LiteralPath $backupRoot -Directory |
    Where-Object { $_.Name -like 'dev-*' } |
    Sort-Object Name -Descending | Select-Object -First 1)
  if ($latest.Count -eq 0) { throw "No dev-* backups in $backupRoot." }
  $BackupDir = $latest[0].FullName
}

$arguments = @{ BackupDir = $BackupDir }
if (-not $Full) {
  $arguments.PluginOnly = $true
  # Plugin-only restore does not touch the profile, so a running DSH is fine.
  $arguments.Force = $true
} elseif ($Force) {
  $arguments.Force = $true
}
if ($RestoreGit) { $arguments.RestoreGit = $true }
if ($Install) { $arguments.Install = $true }

& (Join-Path $PSScriptRoot 'profile-rollback.ps1') @arguments

Write-Host ''
if ($Full) {
  Write-Host 'Profile and plugin restored. Start DSH and verify the panel.'
} else {
  Write-Host 'Plugin files restored (profile untouched).'
  Write-Host 'Refresh the Harness interface; restart DSH only if the host part changed.'
}
