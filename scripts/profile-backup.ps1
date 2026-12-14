#requires -Version 5.1
<#
.SYNOPSIS
  Backs up the DSH profile, the built BPND IDE plugin and git metadata.

.DESCRIPTION
  Creates <workspace>\.dev\backup\dev-<timestamp>-<tag>\ with:
    profile\  package.json, pnpm-lock.yaml, cordis.patch.yml, cordis.yml,
              pnpm-workspace.yaml, compatibility.json
    plugin\   client.js, index.js, package.json, cordis.patch.yml,
              src\client.js, locale\
    git\      HEAD, config, index, packed-refs, refs\
    manifest.json

  The workspace is the parent directory of the repository. The script writes
  only inside <workspace>\.dev\backup and never changes the profile itself.

.PARAMETER ProfileName
  DSH profile name. Defaults to $env:DSH_PROFILE or "desktop".

.PARAMETER Tag
  Optional suffix for the backup directory.

.PARAMETER Keep
  How many dev-* backups to keep. Older dev-* backups are removed; backups
  created by other tools are never touched. 0 keeps every backup (used by the
  rollback's safety copy so an explicitly chosen older backup is never pruned).

.PARAMETER SkipValidation
  Do not parse the copied package.json files. Used by the rollback script when
  the live profile is already broken.

.EXAMPLE
  powershell -File scripts/profile-backup.ps1 -Tag before-ssh-step-1
#>
[CmdletBinding()]
param(
  [string]$ProfileName = '',
  [string]$Tag = 'manual',
  [int]$Keep = 5,
  [switch]$SkipValidation
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $repoRoot

if ([string]::IsNullOrWhiteSpace($ProfileName)) {
  if (-not [string]::IsNullOrWhiteSpace($env:DSH_PROFILE)) { $ProfileName = $env:DSH_PROFILE }
  else { $ProfileName = 'desktop' }
}
if (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) { $dshHome = $env:DSH_HOME }
else { $dshHome = Join-Path $env:USERPROFILE '.dsh' }

$profileDir = Join-Path $dshHome (Join-Path 'profiles' $ProfileName)
$backupRoot = Join-Path $workspace '.dev\backup'
if (-not (Test-Path -LiteralPath $profileDir)) { throw "Profile directory not found: $profileDir" }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dest = Join-Path $backupRoot ("dev-" + $stamp + "-" + $Tag)
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'profile') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'plugin') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'git') | Out-Null

$copied = @()

function Copy-Optional([string]$Source, [string]$Target) {
  if (Test-Path -LiteralPath $Source) {
    $parent = Split-Path -Parent $Target
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
      New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Copy-Item -LiteralPath $Source -Destination $Target -Recurse -Force
    return $true
  }
  return $false
}

foreach ($name in @('package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'cordis.yml', 'pnpm-workspace.yaml', 'compatibility.json')) {
  if (Copy-Optional (Join-Path $profileDir $name) (Join-Path $dest ("profile\" + $name))) {
    $copied += "profile\" + $name
  }
}

# The profile-local packages are referenced by link: and are small; without
# them a restored package.json can point at a missing directory.
if (Copy-Optional (Join-Path $profileDir 'local') (Join-Path $dest 'profile\local')) {
  $copied += 'profile\local'
}

# Non-secret panel data owned by the profile: attached local roots and the
# restored UI state. SSH keys and connection profiles live outside the profile
# (~/.dsh/bpnd-ide/ssh) and are deliberately not copied here.
$profileData = Join-Path $profileDir 'bpnd-ide'
if (Test-Path -LiteralPath $profileData) {
  $dataTarget = Join-Path $dest 'profile\bpnd-ide'
  foreach ($name in @('roots.json', 'ui-state.json')) {
    if (Copy-Optional (Join-Path $profileData $name) (Join-Path $dataTarget $name)) {
      $copied += "profile\bpnd-ide\$name"
    }
  }
}

foreach ($name in @('package.json', 'client.js', 'index.js', 'cordis.patch.yml')) {
  if (Copy-Optional (Join-Path $repoRoot $name) (Join-Path $dest ("plugin\" + $name))) {
    $copied += "plugin\" + $name
  }
}

# Copy the whole src tree: host helpers (ssh-host, copy, roots), the client
# source and the generated xterm CSS all participate in the built plugin.
if (Copy-Optional (Join-Path $repoRoot 'src') (Join-Path $dest 'plugin\src')) {
  $copied += 'plugin\src'
}

if (Copy-Optional (Join-Path $repoRoot 'locale') (Join-Path $dest 'plugin\locale')) {
  $copied += 'plugin\locale'
}

$gitDir = Join-Path $repoRoot '.git'
foreach ($name in @('HEAD', 'config', 'index', 'packed-refs')) {
  if (Copy-Optional (Join-Path $gitDir $name) (Join-Path $dest ("git\" + $name))) {
    $copied += "git\" + $name
  }
}
if (Copy-Optional (Join-Path $gitDir 'refs') (Join-Path $dest 'git\refs')) {
  $copied += 'git\refs'
}

# Validate the copied manifests before reporting success.
if (-not $SkipValidation) {
  foreach ($manifestPath in @((Join-Path $dest 'profile\package.json'), (Join-Path $dest 'plugin\package.json'))) {
    if (Test-Path -LiteralPath $manifestPath) {
      $raw = [IO.File]::ReadAllText($manifestPath)
      $null = $raw | ConvertFrom-Json
    }
  }
}

$head = ''
if (Get-Command git -ErrorAction SilentlyContinue) {
  $head = (& git -C $repoRoot rev-parse HEAD 2>$null)
  if ($LASTEXITCODE -ne 0) { $head = '' }
  else { $head = $head.Trim() }
}

function Get-HarnessFingerprint {
  $installDir = $null
  if (-not [string]::IsNullOrWhiteSpace($env:DSH_NODE_EXECUTABLE)) {
    $installDir = Split-Path -Parent $env:DSH_NODE_EXECUTABLE
  }
  if ($installDir -eq $null -or -not (Test-Path -LiteralPath $installDir)) {
    $installDir = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'
  }
  $version = ''
  $versionFile = Join-Path $installDir 'version'
  if (Test-Path -LiteralPath $versionFile) {
    $version = (Get-Content -LiteralPath $versionFile -Raw).Trim()
  }
  $asar = Join-Path $installDir 'resources\app.asar'
  $asarInfo = $null
  if (Test-Path -LiteralPath $asar) {
    $info = Get-Item -LiteralPath $asar
    $asarInfo = [ordered]@{
      length       = $info.Length
      lastWriteUtc = $info.LastWriteTimeUtc.ToString('o')
    }
  }
  return [ordered]@{ appVersion = $version; asar = $asarInfo; installDir = $installDir }
}

$harness = Get-HarnessFingerprint
$manifest = [ordered]@{
  createdAt   = (Get-Date).ToString('o')
  profileName = $ProfileName
  profileDir  = $profileDir
  repoRoot    = $repoRoot
  repoHead    = $head
  harness     = $harness
  files       = $copied
}
$json = $manifest | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $dest 'manifest.json'), $json, [Text.UTF8Encoding]::new($false))

$devBackups = @(Get-ChildItem -LiteralPath $backupRoot -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like 'dev-*' } |
  Sort-Object Name -Descending)
if ($Keep -gt 0 -and $devBackups.Count -gt $Keep) {
  $devBackups | Select-Object -Skip $Keep | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
  }
}

Write-Host "Backup created: $dest"
Write-Host ("Copied entries: " + $copied.Count)
if ($head -ne '') { Write-Host "Repo HEAD: $head" }
Write-Host ''
Write-Host 'Restore with:'
Write-Host ('  powershell -File "' + (Join-Path $PSScriptRoot 'profile-rollback.ps1') + '" -BackupDir "' + $dest + '"')
