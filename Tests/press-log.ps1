# Synthetic arithmetic tests only. No timing measurements are delivered here.
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$log = "work/press-$([guid]::NewGuid()).csv"
$rows = @(Import-Csv -LiteralPath "Tests/blank-press-log.csv")
function Confirm-Rejected([string]$Message) {
    $rows | Export-Csv -LiteralPath $log -NoTypeInformation
    try {
        & ./Scripts/measure-press.ps1 -Log $log
    } catch {
        if ($_.Exception.Message -like "*$Message*") {return}
        throw
    }
    throw "Expected rejection for $Message"
}
function Read-GeneratedPresses {
    $rows | Export-Csv -LiteralPath $log -NoTypeInformation
    & ./Scripts/measure-press.ps1 -Log $log
}
Confirm-Rejected 'Unverified'
foreach ($r in $rows) {
    $r.sample_rate = '48000'
    $r.trigger_frame = '200'
    $r.first_headphone_frame = if ([int]$r.press -le 95) {'1160'} else {'1161'}
    $r.missed_kick = 'no'
    $r.notes = 'Synthetic arithmetic test'
}
$rows[99].first_headphone_frame = '1520'
$boundary = Read-GeneratedPresses
if (!$boundary.passed -or $boundary.within_20_ms -ne 95 -or $boundary.worst_observed_ms -ne 27.5 -or $boundary.worst_press -ne 100) {
    throw 'Failed 95/100 boundary or slowest press'
}
$rows[94].first_headphone_frame = '1161'
if ((Read-GeneratedPresses).passed) {throw '94 hits must fail'}
$rows[94].first_headphone_frame = '1160'
$rows[99].first_headphone_frame = ''
$rows[99].missed_kick = 'yes'
$missing = Read-GeneratedPresses
if ($missing.passed -or $missing.within_20_ms -ne 95 -or $missing.missed_kicks[0] -ne 100) {throw 'A missed attack must fail'}
$rows[0].first_headphone_frame = '1'
Confirm-Rejected 'before contact'
$rows[0].press = 2
Confirm-Rejected 'in order'
Write-Output 'PASS analyzer arithmetic and rejection cases with synthetic data only'
