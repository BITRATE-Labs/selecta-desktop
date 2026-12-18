# Uses the synthetic files created by Tests/long-track.py. Needs no sound card.
param(
    [Parameter(Mandatory)][string] $InputFolder,
    [Parameter(Mandatory)][string] $ResultFolder,
    [string] $Tool = 'target/release/format-check.exe'
)
$ErrorActionPreference = 'Stop'
$tracks = Get-Item -LiteralPath $InputFolder
$results = New-Item -ItemType Directory -Path $ResultFolder
$old = Get-Content -LiteralPath (Join-Path $tracks 'results.json') -Raw | ConvertFrom-Json
function Confirm-LongFixtures {
    foreach ($name in 'long.wav','long.flac') {
        $hash = (Get-FileHash -LiteralPath (Join-Path $tracks $name)).Hash
        if ($hash -ne $old.source_sha256.$name) { throw "Unexpected fixture $name" }
    }
}
Confirm-LongFixtures
$clock = [Diagnostics.Stopwatch]::StartNew()
$out = Join-Path $results 'listen.json'
$p = Start-Process -FilePath $Tool -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError (Join-Path $results 'listen.log') -ArgumentList ('"' + $tracks.FullName + '" --listen-only')
$working = $paged = 0
while (!$p.WaitForExit(25)) {
    $p.Refresh()
    $working = [Math]::Max($working, $p.PeakWorkingSet64)
    $paged = [Math]::Max($paged, $p.PeakPagedMemorySize64)
}
$p.WaitForExit()
$clock.Stop()
if ($p.ExitCode) { throw "File check failed, see $results/listen.log" }
Confirm-LongFixtures
$rows = Get-Content -LiteralPath $out -Raw | ConvertFrom-Json
if ($rows.Count -ne 2 -or !$working -or !$paged) { throw 'No recordings or memory measurements' }
foreach ($item in $old.matches) {
    $match = @($rows | Where-Object file -EQ $item.file)
    if ($match.Count -ne 1) { throw "Unexpected files for $($item.file)" }
    $a = $match[0].excerpt
    if ($a.frames -ne $item.frames -or $a.start -ne [Math]::Floor($item.frames/3)+1 -or $a.heard -ne 576000 -or $a.master_leak -ne $false) {
        throw "Preview disagrees with full decode for $($item.file)"
    }
}
$report = [ordered]@{
    method = 'The standalone Rust format check verifies both complete recordings, then decodes and auditions a 12-second excerpt from each. Process high-water marks sampled every 25 ms.'
    binary = (Get-FileHash -LiteralPath $Tool).Hash
    verified_seconds = [math]::Round($clock.Elapsed.TotalSeconds,3)
    peak_working_set_bytes = $working
    peak_paged_bytes = $paged
    files = $rows
}
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $results 'memory.json') -Encoding utf8
if ($working -gt 128MB -or $paged -gt 128MB) { throw 'A short preview retained too much memory' }
Write-Output "PASS two long recordings, peak working set $working bytes, peak paged $paged bytes"
