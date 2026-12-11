#requires -Version 5.1
<#
.SYNOPSIS
  Restores the DSH profile and the built BPND IDE plugin from a backup.

.DESCRIPTION
  Emergency rollback for BPND IDE development. It:
    1. refuses to run while DSH looks alive unless -Force is given;
    2. makes a safety backup of the current profile and build;
    3. restores profile files and built plugin files from the chosen backup;
    4. optionally restores git metadata (-RestoreGit);
    5. validates the manifests and JavaScript syntax;
    6. optionally runs pnpm install in the profile (-Install), or does so when
       the profile link is missing.

  It never edits app.asar and never deletes the plugin source repository.

.PARAMETER ProfileName
  DSH profile name. Defaults to $env:DSH_PROFILE or "desktop".

.PARAMETER BackupDir
  A dev-* backup directory created by profile-backup.ps1. Defaults to the
  newest one under <workspace>\.dev\backup.

.PARAMETER Install
  Run pnpm install in the profile after restoring. Needed when package.json or
  pnpm-lock.yaml changed, or when the node_modules link is missing.

.PARAMETER RestoreGit
  Also restore .git\HEAD, config, index, packed-refs and refs from the backup.
  This rewrites the git index; use it only when git metadata is damaged.

.PARAMETER Force
  Skip the check for a running Harness process.

.EXAMPLE
  powershell -File scripts/profile-rollback.ps1 -Install
#>
[CmdletBinding()]
param(
  [string]$ProfileName = '',
  [string]$BackupDir = '',
  [switch]$Install,
  [switch]$RestoreGit,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $repoRoot
$backupRoot = Join-Path $workspace '.dev\backup'

if ([string]::IsNullOrWhiteSpace($ProfileName)) {
  if (-not [string]::IsNullOrWhiteSpace($env:DSH_PROFILE)) { $ProfileName = $env:DSH_PROFILE }
  else { $ProfileName = 'desktop' }
}
if (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) { $dshHome = $env:DSH_HOME }
else { $dshHome = Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome (Join-Path 'profiles' $ProfileName)

if (-not (Test-Path -LiteralPath $profileDir)) { throw "Profile directory not found: $profileDir" }

if (-not $Force) {
  $running = @(Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like '*DeepSeek*' })
  if ($running.Count -gt 0) {
    $names = ($running | ForEach-Object { $_.ProcessName } | Select-Object -Unique) -join ', '
    throw "DSH looks running ($names). Quit it completely (tray -> Exit), then rerun. Use -Force only if you are sure."
  }
}

if ([string]::IsNullOrWhiteSpace($BackupDir)) {
  if (-not (Test-Path -LiteralPath $backupRoot)) { throw "No backups found in $backupRoot." }
  $latest = @(Get-ChildItem -LiteralPath $backupRoot -Directory |
    Where-Object { $_.Name -like 'dev-*' } |
    Sort-Object Name -Descending | Select-Object -First 1)
  if ($latest.Count -eq 0) { throw "No dev-* backups in $backupRoot. Pass -BackupDir explicitly." }
  $BackupDir = $latest[0].FullName
}

$profileBackup = Join-Path $BackupDir 'profile'
if (-not (Test-Path -LiteralPath (Join-Path $profileBackup 'package.json'))) {
  throw "Backup does not contain profile\package.json: $BackupDir"
}

# Safety copy of the current state before overwriting. Validation may fail if
# the live profile is already broken, so validation is skipped here.
try {
  & (Join-Path $PSScriptRoot 'profile-backup.ps1') -Tag 'pre-rollback' -SkipValidation
  Write-Host "Current state backed up before rollback."
} catch {
  Write-Warning "Safety backup failed: $($_.Exception.Message)"
}

foreach ($name in @('package.json', 'cordis.patch.yml', 'cordis.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'compatibility.json')) {
  $src = Join-Path $profileBackup $name
  if (Test-Path -LiteralPath $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $profileDir $name) -Force
  }
}

$pkgPath = Join-Path $profileDir 'package.json'
$raw = [IO.File]::ReadAllText($pkgPath)
$null = $raw | ConvertFrom-Json

$pluginBackup = Join-Path $BackupDir 'plugin'
if (Test-Path -LiteralPath $pluginBackup) {
  foreach ($name in @('package.json', 'client.js', 'index.js', 'cordis.patch.yml')) {
    $src = Join-Path $pluginBackup $name
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $repoRoot $name) -Force
    }
  }
  $src = Join-Path $pluginBackup 'src\client.js'
  if (Test-Path -LiteralPath $src) {
    New-Item -ItemType Directory -Force -Path (Join-Path $repoRoot 'src') | Out-Null
    Copy-Item -LiteralPath $src -Destination (Join-Path $repoRoot 'src\client.js') -Force
  }
  $src = Join-Path $pluginBackup 'locale'
  if (Test-Path -LiteralPath $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $repoRoot 'locale') -Recurse -Force
  }
} else {
  Write-Warning "Backup has no plugin\ directory; only the profile was restored."
}

if ($RestoreGit) {
  $gitBackup = Join-Path $BackupDir 'git'
  $gitDir = Join-Path $repoRoot '.git'
  if (Test-Path -LiteralPath $gitBackup) {
    foreach ($name in @('HEAD', 'config', 'index', 'packed-refs')) {
      $src = Join-Path $gitBackup $name
      if (Test-Path -LiteralPath $src) {
        Copy-Item -LiteralPath $src -Destination (Join-Path $gitDir $name) -Force
      }
    }
    $src = Join-Path $gitBackup 'refs'
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $gitDir 'refs') -Recurse -Force
    }
  } else {
    Write-Warning "Backup has no git\ directory; git metadata was not restored."
  }
}

$runtimeRoot = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies'
$node = Join-Path $runtimeRoot 'node\bin\node.exe'
if (-not (Test-Path -LiteralPath $node)) {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($null -eq $command) { throw 'Node not found: neither the DSH runtime nor PATH has node.' }
  $node = $command.Source
}

foreach ($name in @('index.js', 'client.js')) {
  $file = Join-Path $repoRoot $name
  if (Test-Path -LiteralPath $file) {
    & $node --check $file
    if ($LASTEXITCODE -ne 0) { throw "node --check failed for $name after restore." }
  }
}

$linkPath = Join-Path $profileDir 'node_modules\dsh-bpnd-ide'
$needInstall = $Install.IsPresent
if (-not (Test-Path -LiteralPath $linkPath)) {
  $needInstall = $true
  Write-Warning "Profile link is missing: $linkPath. Running pnpm install."
}

if ($needInstall) {
  $pnpm = Join-Path $runtimeRoot 'pnpm\bin\pnpm.mjs'
  if (-not (Test-Path -LiteralPath $pnpm)) {
    $pnpm = Join-Path $runtimeRoot 'pnpm\bin\pnpm.cjs'
  }
  if (Test-Path -LiteralPath $pnpm) {
    Write-Host 'Running pnpm install in the profile...'
    & $node $pnpm install --dir $profileDir
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed with exit code $LASTEXITCODE." }
  } else {
    $pnpmCommand = Get-Command pnpm -ErrorAction SilentlyContinue
    if ($null -eq $pnpmCommand) { throw 'pnpm not found: cannot repair the profile link.' }
    Write-Host 'Running pnpm install in the profile...'
    & $pnpmCommand.Source install --dir $profileDir
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed with exit code $LASTEXITCODE." }
  }
}

Write-Host ''
Write-Host "Rollback completed from: $BackupDir"
Write-Host 'Start DSH and verify that it boots and the panel loads.'
