# Recount a Selecta Beat Jump sweep. Local file only. No controller I/O.
param(
    [Parameter(Mandatory)][string]$Log,
    [ValidateRange(1,4)][int[]]$Deck = @(1,2,3,4),
    [ValidateRange(1,2)][int[]]$Page = @(1,2),
    [ValidateSet('Normal','Shift')][string[]]$Layer = @('Normal','Shift'),
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$test = Get-Content -Raw -Encoding UTF8 -LiteralPath $Log | ConvertFrom-Json
if ($test.source -ne 'DDJ-FLX10 MIDI E1' -or $test.simulated -isnot [bool]) {
    throw 'Select a log saved in File > Controller settings > Check controls.'
}
$start = [long]$test.jumps.afterMessage
$omitted = [long]$test.dropped
if ($omitted -lt 0 -or $start -lt $omitted -or $start -gt $test.count -or
    ($test.rows.Count + $omitted) -ne $test.count) {
    throw 'The log does not contain the full sweep. Reset taps and save immediately after the test.'
}
# Decode notes independently, using E1 97..9E and 20..2F (hexadecimal).
# A Note Off can have a nonzero release velocity.
$downs = New-Object 'int[]' 128
$ups = New-Object 'int[]' 128
$routing = New-Object 'bool[]' 128
$order = New-Object 'bool[]' 128
$clock = -1
for ($i = $start - $omitted; $i -lt $test.rows.Count; $i++) {
    $r = $test.rows[$i]
    if ($r.bytes.Count -ne 3 -or $r.us -lt $clock) { throw 'Incomplete or out-of-order capture.' }
    $clock = $r.us
    $s, $n, $v = $r.bytes
    if ($s -lt 128 -or $s -gt 191 -or $n -lt 0 -or $n -ge 128 -or $v -lt 0 -or $v -ge 128) {
        throw "Invalid message $($i + 1 + $omitted)."
    }
    if ($s -ge 176) { continue }
    $ch = ($s -band 15) - 7
    if ($ch -lt 0 -or $ch -ge 8 -or $n -lt 32 -or $n -gt 47) { continue }
    $slot = 16 * $ch + $n - 32
    $down = (($s -band 240) -eq 144 -and $v -gt 0)
    if ($down) {
        if ($ups[$slot] -ne 0) { $order[$slot] = $true }
        $downs[$slot]++
    } else {
        if ($downs[$slot] -eq 0) { $order[$slot] = $true }
        $ups[$slot]++
    }
    $name = 'abcd'[$ch -shr 1].ToString() + '.'
    if ($ch % 2) { $name += 'shift' }
    $name += 'pad' + ($n % 8 + 1)
    if ($r.target -ne $name -or $r.down -ne $down -or $null -eq $r.bank -or
        $r.bank.Count -ne 2 -or $r.bank[0] -ne 2 -or $r.bank[1] -ne (($n - 32) -shr 3)) {
        $routing[$slot] = $true
    }
}
$cards = @{}
foreach ($c in $test.jumps.cards) {
    $index = [int](4 * ($c.deck - 1) + 2 * [int]$c.shift + $c.page - 1)
    if ($c.deck -notin 1..4 -or $c.page -notin 1,2 -or $c.shift -isnot [bool] -or
        $c.taps.Count -ne 8 -or $c.beats.Count -ne 8 -or $cards.ContainsKey($index)) {
        throw 'Invalid or duplicate pad grid.'
    }
    $cards[$index] = $c
}
$issues = @()
$total = 0
$grids = foreach ($idx in 0..15) {
    $d = 1 + ($idx -shr 2)
    $l = @('Normal','Shift')[($idx -shr 1) % 2]
    $p = 1 + $idx % 2
    if ($d -notin $Deck -or $l -notin $Layer -or $p -notin $Page) { continue }
    $card = $cards[$idx]
    $failed = @()
    for ($j=0; $j -lt 8; $j++) {
        $total++
        $k = 8*$idx + $j
        $problems = @()
        if ($downs[$k] -ne 1 -or $ups[$k] -ne 1) { $problems += "$($downs[$k]) down, $($ups[$k]) up" }
        if ($order[$k]) { $problems += 'unexpected order' }
        if ($routing[$k]) { $problems += 'unmapped or suppressed' }
        if ($null -eq $card) {
            $problems += 'missing grid'
        } else {
            $t = $card.taps[$j]
            if ($t.presses -ne 1 -or $t.releases -ne 1) { $problems += 'incomplete or repeated tap' }
            foreach ($flag in 'held','suppressed','unmatched','interrupted') {
                if ($t.$flag) { $problems += $flag }
            }
        }
        if ($problems.Count) {
            $failed += ($j+1)
            $issues += [pscustomobject]@{
                Deck=$d; Page=$p; Layer=$l; Pad=($j+1); Reason=($problems -join ', ')
            }
        }
    }
    $jumps = if ($null -ne $card) { $card.beats -join ' ' } else { 'No taps' }
    [pscustomobject]@{
        Deck=$d; Page=$p; Layer=$l; Clean=(8-$failed.Count); Check=($failed -join ', '); Beats=$jumps
    }
}
if ($total -eq 0) { throw 'Select at least one grid.' }
$result = [pscustomobject]@{
    Simulated=$test.simulated; Checked=$total; Clean=($total-$issues.Count)
    Grids=@($grids); Issues=$issues
}
if ($Json) { $result | ConvertTo-Json -Depth 6; return }
if ($test.simulated) { 'Simulated MIDI capture' } else { 'Local MIDI capture' }
"$($result.Clean) of $total slots had one press and one release. Audio and light behavior require a separate check."
$result.Grids | Format-Table -AutoSize
if ($issues.Count) { $issues | Format-Table -Wrap -AutoSize }
