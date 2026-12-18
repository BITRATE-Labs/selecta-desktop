# Read-only package integrity check. Runs on Windows PowerShell or PowerShell 7.
param([switch] $Inventory, [switch] $Release)
$ErrorActionPreference = 'Stop'
# This inventory is independent of the hashes generated during packaging.
$files = @(
    'docs/Installation.md','docs/Rekordbox.md','docs/MIDI Learn.md','docs/Performance.md',
    'docs/manual.md','docs/Rooms.md','docs/Local tool.md',
    'docs/DDJ-FLX10.md','docs/Library-and-pads.md','docs/Display.md','docs/Versions.md',
    'docs/Connections.md','docs/ORIGINS.md',
    'StemEngine/SelectaParts.exe','StemEngine/htdemucs_fixed.onnx','StemEngine/HTDemucs-LICENSE.txt',
    'StemEngine/onnxruntime.dll','StemEngine/LICENSE','StemEngine/ThirdPartyNotices.txt',
    'LibraryReader.exe','Notices/Reader licenses.txt','Selecta.exe','SelectaTool.exe','SelectaClock.exe',
    'LICENSE','OpenVR/LICENSE','OpenVR/openvr_api.dll','Verify.ps1','Notices/License texts.txt','Notices/Libraries.json'
)
$remaining = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
foreach ($name in $files) {
    if (!$remaining.Add($name)) { throw "Duplicate package filename $name" }
}
# Guides for features that release builds hide (docs/Feature-flags.md).
$testingOnly = @('docs/DDJ-FLX10.md')
if ($Inventory) { return @($files | Where-Object { !$Release -or $testingOnly -notcontains $_ }) }
foreach ($row in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'SHA256SUMS.txt')) {
    if ($row -notmatch '^([0-9A-F]{64})  ([A-Za-z0-9 ._/-]+)$' -or $row.Contains('..')) {throw 'Invalid checksum row'}
    $expected = $Matches[1]
    $name = $Matches[2]
    if (!$remaining.Remove($name)) { throw "Unexpected or duplicate package entry $name" }
    $actual = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name) -Algorithm SHA256).Hash
    if ($actual -ne $expected) {throw "Checksum mismatch in $name"}
}
$shipped = $files.Count - $remaining.Count
foreach ($name in $testingOnly) { [void]$remaining.Remove($name) }
if ($remaining.Count) {throw "Missing package entries $($remaining -join ', ')"}
"All $shipped package files match SHA-256."
