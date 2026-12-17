#requires -Version 5.1
<#
.SYNOPSIS
  Disables or re-enables BPND IDE in a DSH profile without removing its files.

.DESCRIPTION
  Emergency recovery when the BPND IDE plugin prevents DSH from starting or
  makes its interface unusable. The script edits only the top-level BPND IDE
  row in <profile>\cordis.patch.yml: it writes `disabled: true` by default or
  `disabled: false` with -Enable. The dependency, bundle list, plugin sources
  and the profile link are left untouched, so enabling it again needs no
  install.

  Before writing, the original file is copied beside it as
  cordis.patch.yml.bak-<yyyyMMdd-HHmm>. Writes are UTF-8 without BOM and the
  result is read back and checked. The script refuses to edit a profile while
  DSH is running unless -Force is supplied (the change then applies on the
  next start). -Status is read-only and prints the current state.

.PARAMETER ProfileName
  DSH profile name. Defaults to $env:DSH_PROFILE or "desktop".

.PARAMETER ProfileDir
  Explicit profile directory; overrides ProfileName.

.PARAMETER PluginId
  Loader row id of the plugin. Defaults to "bpnd-ide".

.PARAMETER PluginName
  Package name of the plugin. Defaults to "dsh-bpnd-ide".

.PARAMETER Enable
  Set disabled: false instead of disabling the plugin.

.PARAMETER Status
  Only report whether the plugin is disabled or enabled.

.PARAMETER Force
  Allow changing the profile while DSH is running.

.EXAMPLE
  powershell -File scripts/disable-plugin.ps1

.EXAMPLE
  powershell -File scripts/disable-plugin.ps1 -Status

.EXAMPLE
  powershell -File scripts/disable-plugin.ps1 -Enable
#>
[CmdletBinding()]
param(
  [string]$ProfileName = '',
  [string]$ProfileDir = '',
  [string]$PluginId = 'bpnd-ide',
  [string]$PluginName = 'dsh-bpnd-ide',
  [switch]$Enable,
  [switch]$Status,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ProfileDir)) {
  if ([string]::IsNullOrWhiteSpace($ProfileName)) {
    if (-not [string]::IsNullOrWhiteSpace($env:DSH_PROFILE)) { $ProfileName = $env:DSH_PROFILE }
    else { $ProfileName = 'desktop' }
  }
  if (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) { $dshHome = $env:DSH_HOME }
  else { $dshHome = Join-Path $env:USERPROFILE '.dsh' }
  $ProfileDir = Join-Path $dshHome (Join-Path 'profiles' $ProfileName)
}

$ProfileDir = [IO.Path]::GetFullPath($ProfileDir)
if (-not (Test-Path -LiteralPath $ProfileDir)) { throw "Profile directory not found: $ProfileDir" }
$patchPath = Join-Path $ProfileDir 'cordis.patch.yml'
if (-not (Test-Path -LiteralPath $patchPath)) { throw "Profile patch not found: $patchPath" }

function Normalize-Scalar([string]$value) {
  $v = $value.Trim()
  if ($v.Length -ge 2) {
    $first = $v.Substring(0, 1)
    $last = $v.Substring($v.Length - 1, 1)
    if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
      return $v.Substring(1, $v.Length - 2)
    }
  }
  return $v
}

$raw = [IO.File]::ReadAllText($patchPath)
$newline = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }
$trailingNewline = $raw.EndsWith("`n")
$lines = [System.Collections.Generic.List[string]]::new()
foreach ($line in [regex]::Split($raw, "\r?\n")) { $lines.Add($line) }
if ($trailingNewline -and $lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') {
  $lines.RemoveAt($lines.Count - 1)
}

# A loaded profile patch is a YAML sequence. Find one top-level entry whose id
# and name both select the plugin.
$blocks = @()
for ($i = 0; $i -lt $lines.Count; $i++) {
  if ($lines[$i] -match '^-\s*(.*)$') {
    $end = $i
    for ($j = $i + 1; $j -lt $lines.Count; $j++) {
      if ($lines[$j] -match '^-\s') { break }
      $end = $j
    }
    $fields = @{}
    for ($k = $i; $k -le $end; $k++) {
      $line = $lines[$k]
      if ($k -eq $i -and $line -match '^-\s*(.*)$') {
        if ($Matches[1] -ne '') { $line = '  ' + $Matches[1] }
        else { $line = '' }
      }
      if ($line -match '^  ([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$') {
        $fields[$Matches[1]] = if ($Matches.Count -gt 2 -and $null -ne $Matches[2]) { $Matches[2] } else { '' }
      }
    }
    $id = if ($fields.ContainsKey('id')) { Normalize-Scalar $fields['id'] } else { '' }
    $name = if ($fields.ContainsKey('name')) { Normalize-Scalar $fields['name'] } else { '' }
    if ($id -eq $PluginId -and $name -eq $PluginName) {
      $blocks += [pscustomobject]@{ Start = $i; End = $end }
    }
  }
}

if ($blocks.Count -gt 1) {
  throw "More than one profile patch row matches id '$PluginId' and name '$PluginName'; fix the patch manually."
}

$target = if ($blocks.Count -eq 1) { $blocks[0] } else { $null }
$disabledValue = ''
if ($target -ne $null) {
  for ($k = $target.Start; $k -le $target.End; $k++) {
    $line = $lines[$k]
    if ($k -eq $target.Start -and $line -match '^-\s*(.*)$') {
      if ($Matches[1] -ne '') { $line = '  ' + $Matches[1] } else { $line = '' }
    }
    if ($line -match '^  disabled:\s*(.*)$') {
      $disabledValue = $Matches[1].Trim()
      break
    }
  }
}

$isDisabled = $target -ne $null -and $disabledValue -match '^(true|yes|on)$'
if ($Status) {
  if ($isDisabled) {
    Write-Host "BPND IDE is disabled in $patchPath"
    Write-Host "Enable with: powershell -File `"$PSCommandPath`" -Enable"
    exit 0
  }
  if ($target -eq $null) {
    Write-Host "BPND IDE has no explicit disable override in $patchPath (it is enabled by the bundle list)."
  } elseif ($disabledValue -eq '' -or $disabledValue -match '^(false|no|off)$') {
    Write-Host "BPND IDE is enabled in $patchPath"
  } else {
    Write-Host "BPND IDE state in ${patchPath}: disabled: $disabledValue"
  }
  exit 0
}

if (-not $Force) {
  $running = @(Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like '*DeepSeek*' })
  if ($running.Count -gt 0) {
    $names = ($running | ForEach-Object { $_.ProcessName } | Select-Object -Unique) -join ', '
    throw "DSH looks running ($names). Quit it completely (tray -> Exit), then rerun. Use -Force only if you are sure the change can wait until the next start."
  }
}

$wanted = if ($Enable) { 'false' } else { 'true' }
$changed = $false
if ($target -eq $null) {
  if ($Enable) {
    Write-Host "BPND IDE already has no disable override in $patchPath; nothing to change."
    exit 0
  }
  if ($lines.Count -gt 0 -and $lines[$lines.Count - 1].Trim() -ne '') { $lines.Add('') }
  $lines.Add("- id: $PluginId")
  $lines.Add("  name: $PluginName")
  $lines.Add("  disabled: $wanted")
  $changed = $true
} else {
  $disabledIndex = -1
  for ($k = $target.Start; $k -le $target.End; $k++) {
    $line = $lines[$k]
    if ($k -eq $target.Start -and $line -match '^-\s*(.*)$') {
      if ($Matches[1] -ne '') { $line = '  ' + $Matches[1] } else { $line = '' }
    }
    if ($line -match '^  disabled:') { $disabledIndex = $k; break }
  }
  if ($disabledIndex -ge 0) {
    $existing = if ($line -match '^  disabled:\s*(.*)$') { $Matches[1].Trim() } else { '' }
    $current = if ($disabledIndex -eq $target.Start -and $lines[$disabledIndex] -match '^-\s*disabled:\s*(.*)$') { $Matches[1].Trim() } else { $existing }
    if ($current -ne $wanted) {
      $indent = '  '
      $lines[$disabledIndex] = "$indent" + "disabled: $wanted"
      $changed = $true
    }
  } else {
    $lines.Insert($target.End + 1, "  disabled: $wanted")
    $changed = $true
  }
}

if (-not $changed) {
  if ($Enable) { Write-Host "BPND IDE is already enabled in $patchPath; nothing to change." }
  else { Write-Host "BPND IDE is already disabled in $patchPath; nothing to change." }
  exit 0
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$backupPath = "${patchPath}.bak-$stamp"
if (Test-Path -LiteralPath $backupPath) {
  $backupPath = "${patchPath}.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
}
Copy-Item -LiteralPath $patchPath -Destination $backupPath -Force

$output = ($lines -join $newline) + $(if ($trailingNewline) { $newline } else { '' })
$tempPath = "${patchPath}.$([guid]::NewGuid().ToString('N')).tmp"
try {
  [IO.File]::WriteAllText($tempPath, $output, [Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $tempPath -Destination $patchPath -Force
} finally {
  if (Test-Path -LiteralPath $tempPath) { Remove-Item -LiteralPath $tempPath -Force }
}

$bytes = [IO.File]::ReadAllBytes($patchPath)
if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
  throw "Refusing to keep a UTF-8 BOM in $patchPath"
}
$check = [IO.File]::ReadAllText($patchPath)
if ($check -notmatch "(?m)^\s*disabled:\s*$wanted\s*$") {
  throw "Could not verify disabled: $wanted in $patchPath; backup is $backupPath"
}

Write-Host "Profile: $ProfileDir"
Write-Host "Backup:  $backupPath"
if ($Enable) {
  Write-Host 'BPND IDE is enabled again. Start DSH and verify the panel.'
} else {
  Write-Host 'BPND IDE is disabled. Start DSH to confirm it boots without this plugin.'
  Write-Host "Enable again with: powershell -File `"$PSCommandPath`" -Enable"
}
