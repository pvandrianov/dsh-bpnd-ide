#requires -Version 5.1
<#
.SYNOPSIS
  Builds and checks BPND IDE, backs up the current state and verifies the
  profile link before a restart.

.DESCRIPTION
  Steps:
    1. back up the current built plugin to <workspace>\.dev\backup\build-<time>
    2. run scripts\build.mjs
    3. node --check index.js and client.js
    4. run the repository tests unless -SkipTests
    5. create a profile backup unless -SkipBackup
    6. verify that the profile still links dsh-bpnd-ide to this repository

  On a build, syntax or test failure the previous client.js is restored so the
  installed panel keeps working. The script does not restart DSH and does not
  write the profile.

.PARAMETER SkipTests
  Do not run scripts\test-*.mjs.

.PARAMETER SkipBackup
  Do not create a profile backup.

.PARAMETER Tag
  Suffix for the profile backup directory.

.EXAMPLE
  powershell -File scripts/dev-deploy.ps1 -Tag before-ssh-step-1
#>
[CmdletBinding()]
param(
  [switch]$SkipTests,
  [switch]$SkipBackup,
  [string]$Tag = 'deploy'
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $repoRoot
$backupRoot = Join-Path $workspace '.dev\backup'

$runtimeRoot = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies'
$node = Join-Path $runtimeRoot 'node\bin\node.exe'
if (-not (Test-Path -LiteralPath $node)) {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($null -eq $command) { throw 'Node not found: neither the DSH runtime nor PATH has node.' }
  $node = $command.Source
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$buildBackup = Join-Path $backupRoot ('build-' + $stamp)
New-Item -ItemType Directory -Force -Path $buildBackup | Out-Null

function Backup-Build {
  foreach ($name in @('client.js', 'index.js', 'package.json', 'cordis.patch.yml')) {
    $src = Join-Path $repoRoot $name
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $buildBackup $name) -Force
    }
  }
  $src = Join-Path $repoRoot 'src'
  if (Test-Path -LiteralPath $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $buildBackup 'src') -Recurse -Force
  }
  $src = Join-Path $repoRoot 'locale'
  if (Test-Path -LiteralPath $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $buildBackup 'locale') -Recurse -Force
  }
}

function Restore-Build {
  foreach ($name in @('client.js', 'index.js', 'package.json', 'cordis.patch.yml')) {
    $src = Join-Path $buildBackup $name
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $repoRoot $name) -Force
    }
  }
  $src = Join-Path $buildBackup 'src'
  if (Test-Path -LiteralPath $src) {
    $dest = Join-Path $repoRoot 'src'
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($child in Get-ChildItem -LiteralPath $src -Force) {
      Copy-Item -LiteralPath $child.FullName -Destination $dest -Recurse -Force
    }
  }
  $src = Join-Path $buildBackup 'locale'
  if (Test-Path -LiteralPath $src) {
    $dest = Join-Path $repoRoot 'locale'
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($child in Get-ChildItem -LiteralPath $src -Force) {
      Copy-Item -LiteralPath $child.FullName -Destination $dest -Recurse -Force
    }
  }
}

if (-not $SkipBackup) {
  try {
    & (Join-Path $PSScriptRoot 'profile-backup.ps1') -Tag $Tag
  } catch {
    throw "Profile backup failed; nothing was built: $($_.Exception.Message)"
  }
}

Backup-Build
Write-Host "Build backup: $buildBackup"

Push-Location $repoRoot
try {
  & $node 'scripts\build.mjs'
  $buildCode = $LASTEXITCODE
} finally {
  Pop-Location
}
if ($buildCode -ne 0) {
  Restore-Build
  throw "Build failed with exit code $buildCode; the previous client.js was restored."
}

$checks = @('index.js', 'client.js')
$srcDir = Join-Path $repoRoot 'src'
if (Test-Path -LiteralPath $srcDir) {
  foreach ($file in Get-ChildItem -LiteralPath $srcDir -Recurse -Filter '*.js' -File) {
    $checks += 'src\' + $file.FullName.Substring($srcDir.Length + 1)
  }
}
foreach ($name in $checks) {
  & $node --check (Join-Path $repoRoot $name)
  if ($LASTEXITCODE -ne 0) {
    Restore-Build
    throw "node --check failed for $name; the previous build was restored."
  }
}

if (-not $SkipTests) {
  foreach ($test in @('test-migrations.mjs', 'test-roots.mjs', 'test-roots-host.mjs', 'test-ui-state.mjs', 'test-sticky-scroll.mjs', 'test-ssh-unload.mjs', 'test-ssh-terminal.mjs', 'test-ssh-paths.mjs', 'test-ssh-binding.mjs', 'test-ssh-agent.mjs', 'test-ssh-text.mjs', 'test-secret-redaction.mjs', 'test-agent-log.mjs', 'test-copy.mjs', 'test-ssh-update.mjs', 'test-ssh-bootstrap.mjs', 'test-ssh-disconnect.mjs', 'test-ssh-session-enter.mjs', 'test-i18n.mjs', 'test-consent.mjs')) {
    & $node (Join-Path $repoRoot ('scripts\' + $test))
    if ($LASTEXITCODE -ne 0) {
      Restore-Build
      throw "Test failed: $test; the previous build was restored."
    }
  }
}

$profileName = $env:DSH_PROFILE
if ([string]::IsNullOrWhiteSpace($profileName)) { $profileName = 'desktop' }
if (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) { $dshHome = $env:DSH_HOME }
else { $dshHome = Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome (Join-Path 'profiles' $profileName)

$pkgPath = Join-Path $profileDir 'package.json'
if (-not (Test-Path -LiteralPath $pkgPath)) { throw "Profile package.json not found: $pkgPath" }
$pkg = [IO.File]::ReadAllText($pkgPath) | ConvertFrom-Json
$spec = $pkg.dependencies.'dsh-bpnd-ide'
if ([string]::IsNullOrWhiteSpace($spec)) { throw "Profile does not depend on dsh-bpnd-ide." }
if ($spec -notlike 'link:*') { Write-Warning "Profile dependency is not link:: $spec" }

$linkPath = Join-Path $profileDir 'node_modules\dsh-bpnd-ide'
if (-not (Test-Path -LiteralPath $linkPath)) {
  Write-Warning "Profile link is missing: $linkPath. Run pnpm install --dir the profile."
} else {
  $item = Get-Item -LiteralPath $linkPath -Force
  if ($item.LinkType -ne 'Junction') {
    Write-Warning "node_modules\dsh-bpnd-ide is not a junction: $($item.LinkType)"
  } else {
    $repoFull = [IO.Path]::GetFullPath($repoRoot)
    $targetOk = $false
    foreach ($target in @($item.Target)) {
      if ([IO.Path]::GetFullPath($target) -ieq $repoFull) { $targetOk = $true }
    }
    if (-not $targetOk) { Write-Warning "Junction target does not match the repository: $($item.Target)" }
  }
}

$buildBackups = @(Get-ChildItem -LiteralPath $backupRoot -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like 'build-*' } |
  Sort-Object Name -Descending)
if ($buildBackups.Count -gt 5) {
  $buildBackups | Select-Object -Skip 5 | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
  }
}

Write-Host ''
Write-Host "Build OK: $repoRoot"
Write-Host "Rollback build: $buildBackup"
Write-Host 'Restart DSH for host changes; refresh the Harness interface for client changes.'
Write-Host 'Full rollback:'
Write-Host ('  powershell -File "' + (Join-Path $PSScriptRoot 'profile-rollback.ps1') + '" -BackupDir "<backup path>"')
