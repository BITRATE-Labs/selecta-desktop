# Read-only analysis of 100 contact-to-headphone measurements. No hardware access.
param([Parameter(Mandatory)][string]$Log)
$ErrorActionPreference = 'Stop'
$rows = @(Import-Csv -LiteralPath $Log)
if ($rows.Count -ne 100) { throw "Expected 100 trials. Found $($rows.Count)." }
$missing = @()
$late = @()
$flagged = @()
$worst = $null
$worstPress = $null
$onTime = 0
for ($i = 1; $i -le 100; $i++) {
    $trial = $rows[$i - 1]
    if ($trial.press -ne [string]$i) {throw "Expected press $i in order."}
    if ($trial.sample_rate -notmatch '^[1-9][0-9]*$' -or $trial.trigger_frame -notmatch '^[0-9]+$') {
        throw "Unverified. Enter the sample rate and trigger frame for press $i."
    }
    $flag = $trial.PSObject.Properties['issues']
    if ($flag -and $flag.Value) { $flagged += $i }
    if ($trial.missed_kick -match '^(yes|true|1)$') {
        if ($trial.first_headphone_frame) {throw "Press $i has both an attack and a missed kick."}
        $missing += $i
        continue
    }
    if ($trial.missed_kick -notmatch '^(no|false|0)$' -or $trial.first_headphone_frame -notmatch '^[0-9]+$') {
        throw "Unverified. Enter yes or no for missed_kick and provide a frame for each heard attack. Check press $i."
    }
    $delta = [long]$trial.first_headphone_frame - [long]$trial.trigger_frame
    if ($delta -lt 0) {throw "Audio before contact on press $i. Check the common clock."}
    $ms = 1000.0 * $delta / [long]$trial.sample_rate
    if ($ms -gt 20) { $late += $i }
    elseif (!$flag -or !$flag.Value) { $onTime++ }
    if ($null -eq $worst -or $ms -gt $worst) {
        $worst = $ms
        $worstPress = $i
    }
}
[pscustomobject]@{
    trials = $rows.Count
    within_20_ms = $onTime
    worst_observed_ms = $worst
    worst_press = $worstPress
    late_presses = $late
    missed_kicks = $missing
    flagged_presses = $flagged
    passed = $onTime -ge 95 -and $missing.Count -eq 0 -and $flagged.Count -eq 0
}
