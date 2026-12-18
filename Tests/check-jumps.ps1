# Test the operator's checker with the captured sweep from an isolated profile.
param(
    [Parameter(Mandatory)][string]$Log,
    [Parameter(Mandatory)][string]$Trial
)
$ErrorActionPreference='Stop'
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath $Log | ConvertFrom-Json
$checker = Join-Path $PSScriptRoot '../Scripts/check-jumps.ps1'
if (!$source.simulated -or $source.jumps.cards.Count -ne 16) { throw 'Use the complete generated test sweep.' }
if (Test-Path -LiteralPath $Trial) { throw 'Choose a fresh test path.' }
$hash = (Get-FileHash -LiteralPath $Log).Hash
$all = & $checker -Log $Log -Json | ConvertFrom-Json
if ($all.Checked -ne 128 -or $all.Clean -ne 128 -or !$all.Simulated -or $all.Issues.Count) {
    throw "Unexpected result for the original log. $($all.Issues[0] | ConvertTo-Json)"
}
$one = & $checker -Log $Log -Deck 4 -Page 2 -Layer Shift -Json | ConvertFrom-Json
if ($one.Clean -ne 8 -or $one.Checked -ne 8) { throw 'Filter failed' }
$start = $source.jumps.afterMessage
if ($source.rows[$start].bytes[0] -ne 158 -or $source.rows[$start].bytes[1] -ne 47) { throw 'Check the input fixture.' }
# Keep the successful summary but send the first attack to the wrong pad.
$source.rows[$start].bytes[1] = 46
# Deliberately drop one release by turning it into an unrelated note.
$source.rows[$start + 5].bytes[1] = 30
$source.jumps.cards[0].taps[0].held=$true
$source.jumps.cards[3].taps[2].interrupted=1
$source.jumps.cards[6].taps[1].suppressed=1
$source.jumps.cards[8].taps[5].unmatched=1
$source.jumps.cards=@($source.jumps.cards | Where-Object { $_.deck -ne 4 -or $_.shift -or $_.page -ne 2 })
$source | ConvertTo-Json -Depth 12 | Set-Content -Encoding UTF8 -LiteralPath $Trial
$bad = & $checker -Log $Trial -Json | ConvertFrom-Json
if ($bad.Clean -ne 113 -or $bad.Issues.Count -ne 15) { throw "Expected 15 detected faults. Got $($bad.Issues.Count)" }
foreach ($word in @('interrupted','suppressed','held','unmatched','missing grid','2 down','0 up','0 down')) {
    if (!($bad.Issues.Reason -match $word)) {throw "Missed $word"}
}
$source.rows=$source.rows[($start+1)..($source.count-1)]
$source.dropped=$start+1
$source | ConvertTo-Json -Depth 12 | Set-Content -Encoding UTF8 -LiteralPath $Trial
$refused=$false
try { & $checker -Log $Trial -Json | Out-Null } catch {
    if ($_.Exception.Message -match 'full sweep') { $refused=$true } else { throw }
}
if (!$refused -or (Get-FileHash -LiteralPath $Log).Hash -ne $hash) { throw 'Truncated data accepted or source changed.' }
[pscustomobject]@{
    simulated=$true; checked=$all.Checked; clean=$all.Clean; single_grid=$one.Clean
    detected=$bad.Issues; truncated_rejected=$refused; unchanged=$true
} | ConvertTo-Json -Depth 6
