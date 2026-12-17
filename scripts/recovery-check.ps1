#requires -Version 5.1
<#
.SYNOPSIS
  Read-only health check of the DSH profile link and the latest dev backup.

.DESCRIPTION
  Verifies that:
    - the profile still links dsh-bpnd-ide to this repository;
    - the latest .dev\backup\dev-* backup contains profile, plugin and src files;
    - the backup records the Harness version/fingerprint and whether it differs
      from the currently installed Harness;
    - the Node runtime and pnpm used by the recovery scripts exist.

  The script never writes to the profile, the repository or the backup.

.EXAMPLE
  powershell -File scripts/recovery-check.ps1
#>
[CmdletBinding()]
param(
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $repoRoot
$backupRoot = Join-Path $workspace '.dev\backup'

if ([string]::IsNullOrWhiteSpace($env:DSH_HOME)) { $dshHome = Join-Path $env:USERPROFILE '.dsh' }
else { $dshHome = $env:DSH_HOME }
$profileName = if ([string]::IsNullOrWhiteSpace($env:DSH_PROFILE)) { 'desktop' } else { $env:DSH_PROFILE }
$profileDir = Join-Path $dshHome (Join-Path 'profiles' $profileName)

$issues = New-Object System.Collections.Generic.List[string]
$notes = New-Object System.Collections.Generic.List[string]

$linkPath = Join-Path $profileDir 'node_modules\dsh-bpnd-ide'
if (-not (Test-Path -LiteralPath $linkPath)) {
  $issues.Add("Profile link is missing: $linkPath")
} else {
  $item = Get-Item -LiteralPath $linkPath -Force
  if ($item.LinkType -ne 'Junction') {
    $issues.Add("node_modules\dsh-bpnd-ide is not a junction: $($item.LinkType)")
  } else {
    $repoFull = [IO.Path]::GetFullPath($repoRoot)
    $targetMatches = $false
    foreach ($target in @($item.Target)) {
      if ([IO.Path]::GetFullPath($target) -ieq $repoFull) { $targetMatches = $true }
    }
    if (-not $targetMatches) { $issues.Add("Junction target does not match the repository: $($item.Target)") }
  }
}

$backups = @(Get-ChildItem -LiteralPath $backupRoot -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like 'dev-*' } |
  Sort-Object Name -Descending)
if ($backups.Count -eq 0) {
  $issues.Add("No dev-* backups in $backupRoot")
} else {
  $latest = $backups[0].FullName
  $required = @(
    'profile\package.json',
    'plugin\package.json',
    'plugin\client.js',
    'plugin\index.js',
    'plugin\src\client.js',
    'plugin\src\ssh-host.js',
    'plugin\src\ssh-agent.js',
    'plugin\src\ssh-binding.js',
    'plugin\src\ssh-sessions.js',
    'plugin\src\settings-migrations.js',
    'plugin\src\seti-icons.js',
    'plugin\src\roots.js',
    'plugin\src\copy.js',
    'plugin\src\secret-redaction.js',
    'plugin\src\pdf-worker.data.js',
    'plugin\src\xterm-css.data.js'
  )
  foreach ($name in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $latest $name))) {
      $issues.Add("Latest backup misses $name")
    }
  }
  $manifestPath = Join-Path $latest 'manifest.json'
  if (-not (Test-Path -LiteralPath $manifestPath)) {
    $issues.Add('Latest backup has no manifest.json')
  } else {
    $manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
    if ($manifest.harness -eq $null) {
      $issues.Add('Latest backup has no Harness fingerprint (created by an older script)')
    } else {
      $installDir = $null
      if (-not [string]::IsNullOrWhiteSpace($env:DSH_NODE_EXECUTABLE)) {
        $installDir = Split-Path -Parent $env:DSH_NODE_EXECUTABLE
      }
      if ($installDir -eq $null -or -not (Test-Path -LiteralPath $installDir)) {
        $installDir = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'
      }
      $currentVersion = ''
      $versionFile = Join-Path $installDir 'version'
      if (Test-Path -LiteralPath $versionFile) {
        $currentVersion = (Get-Content -LiteralPath $versionFile -Raw).Trim()
      }
      $currentAsar = Join-Path $installDir 'resources\app.asar'
      $currentAsarInfo = $null
      if (Test-Path -LiteralPath $currentAsar) {
        $info = Get-Item -LiteralPath $currentAsar
        $currentAsarInfo = [ordered]@{ length = $info.Length; lastWriteUtc = $info.LastWriteTimeUtc.ToString('o') }
      }
      $oldVersion = [string]$manifest.harness.appVersion
      $oldAsar = $manifest.harness.asar
      $changed = ($oldVersion -ne '' -and $currentVersion -ne '' -and $oldVersion -ne $currentVersion) -or (
        $oldAsar -ne $null -and $currentAsarInfo -ne $null -and (
          [string]$oldAsar.length -ne [string]$currentAsarInfo.length -or
          [string]$oldAsar.lastWriteUtc -ne [string]$currentAsarInfo.lastWriteUtc
        )
      )
      if ($changed) {
        $notes.Add("Latest backup was made with another Harness: $oldVersion -> $currentVersion. Use -PluginOnly for a plugin-only restore.")
      } else {
        $notes.Add("Latest backup matches the current Harness: $currentVersion")
      }
    }
    $notes.Add("Latest backup: $latest")
  }
}

$runtimeRoot = Join-Path $dshHome 'dsh-runtimes\dsh-primary-runtime\dependencies'
$node = Join-Path $runtimeRoot 'node\bin\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $issues.Add("Node runtime not found: $node") }
$pnpm = Join-Path $runtimeRoot 'pnpm\bin\pnpm.mjs'
if (-not (Test-Path -LiteralPath $pnpm)) { $issues.Add("pnpm runtime not found: $pnpm") }

$patchFile = Join-Path $profileDir 'cordis.patch.yml'
if (Test-Path -LiteralPath $patchFile) {
  $patchText = [IO.File]::ReadAllText($patchFile)
  if ($patchText -match '(?ms)^-\s+id:\s*[''"]?bpnd-ide[''"]?\s*\r?\n(?:[ \t].*\r?\n)*?[ \t]+disabled:\s*(?:true|yes|on)\s*$') {
    $notes.Add('BPND IDE is disabled in the profile patch. Re-enable with scripts\disable-plugin.ps1 -Enable.')
  }
}

if (-not $Quiet) {
  foreach ($note in $notes) { Write-Host "OK   $note" }
  foreach ($issue in $issues) { Write-Host "FAIL $issue" }
  Write-Host ''
}
if ($issues.Count -gt 0) {
  Write-Host "Recovery check failed: $($issues.Count) issue(s)."
  exit 1
}
Write-Host 'Recovery check passed.'
