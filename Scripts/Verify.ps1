# Read-only package integrity check. Runs on Windows PowerShell or PowerShell 7.
$ErrorActionPreference = 'Stop'
$count = 0
foreach ($row in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'SHA256SUMS.txt')) {
    if ($row -notmatch '^([0-9A-F]{64})  ([A-Za-z0-9 ._/-]+)$' -or $row.Contains('..')) {throw 'Invalid checksum row'}
    $expected = $Matches[1]
    $name = $Matches[2]
    if ($name.StartsWith('/')) {throw 'Invalid package path'}
    $actual = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name) -Algorithm SHA256).Hash
    if ($actual -ne $expected) {throw "Checksum mismatch in $name"}
    $count += 1
}
if ($count -ne 63) {throw "Expected 63 package files. Found $count"}
"All $count package files match SHA-256."
