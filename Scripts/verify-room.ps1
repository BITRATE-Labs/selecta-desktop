# Start with ./Scripts/package.ps1. Use a new directory on every attempt.
param(
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Run = '',
    [switch] $Doubles,
    [switch] $Sets,
    [switch] $SessionsOnly
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if (!$Run) { $Run="rooms-$(Get-Date -Format yyyyMMdd-HHmmss)" }
if ($SessionsOnly -and !$Doubles -and !$Sets) {throw 'Choose -Doubles or -Sets for a sessions-only run'}
$root = "work/$Run"
$zip = "$buildRoot/Selecta-win-x64.zip"
if (Test-Path -LiteralPath $root) { throw "Choose a new trial folder. Found $root" }
& ./Scripts/verify-archive.ps1
if ($LASTEXITCODE) { throw 'ZIP inventory mismatch' }
$outside = (New-Item -ItemType Directory -Path $root).FullName
[IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $zip).Path, $outside)
$app = Join-Path $outside 'Selecta'
& "$app/Verify.ps1"
$lab = & "$PSScriptRoot/lab-app.ps1"
Copy-Item -LiteralPath "$lab/Crate" -Destination "$app/Crate" -Recurse
if (Test-Path -LiteralPath "$app/Data") { throw 'Expected an empty portable profile' }
foreach ($name in 'format-check','room-check','replay-check') {
    if (!(Test-Path -LiteralPath "target/release/$name.exe")) { throw 'Build the release workspace first' }
}
if (!$SessionsOnly) {
    python -B Tests/music-files.py "$root/formats"
    if ($LASTEXITCODE) { throw 'Generated format regression' }
    python -B Tests/sample-rate.py "$root/sample-rate"
    if ($LASTEXITCODE) { throw 'Sample-rate conversion regression' }
    python -B Tests/long-track.py "$root/long"
    if ($LASTEXITCODE) { throw 'Long audio regression' }
    python -B Tests/room.py "$root/circle" $app
    if ($LASTEXITCODE) { throw 'Four-process room regression' }
    python -B Tests/room.py "$root/circle-busy" $app --loaded
    if ($LASTEXITCODE) { throw 'Four-process reconnect under load' }
    python -B Tests/membership.py "$root/membership" $app
    if ($LASTEXITCODE) { throw 'Peer leadership or moderation regression' }
    python -B Tests/membership.py "$root/membership-extra" $app --extra-buffer
    if ($LASTEXITCODE) { throw 'Extra room buffer regression' }
    python -B Tests/usage.py "$root/usage" $app
    if ($LASTEXITCODE) { throw 'Usage preferences regression' }
    foreach ($trial in 'sampler','headset','displays','deck-tools') {
        python -B "Tests/$trial.py" "$root/$trial" $app
        if ($LASTEXITCODE) { throw "Desktop regression in $trial" }
    }
    foreach ($buffer in 'standard','short','extra') {
        $flag = @()
        if ($buffer -ne 'standard') { $flag = @("--$buffer-buffer") }
        & target/release/room-check.exe "$app/Crate" handoff @flag | Set-Content "$root/handoff-$buffer.json" -Encoding utf8
        if ($LASTEXITCODE) { throw "Peer clock regression with $buffer buffer" }
    }
    & target/release/room-check.exe "$app/Crate" 14 30000 | Set-Content "$root/participants.json" -Encoding utf8
    if ($LASTEXITCODE) { throw 'Twenty-one-participant room regression' }
    & target/release/room-check.exe "$app/Crate" presses | Set-Content "$root/presses.json" -Encoding utf8
    if ($LASTEXITCODE) {throw 'Room press measurement failed'}
    & target/release/room-check.exe "$app/Crate" presses --short-buffer | Set-Content "$root/short-presses.json" -Encoding utf8
    if ($LASTEXITCODE) {throw 'Short room press measurement failed'}
    & target/release/room-check.exe "$app/Crate" presses --extra-buffer | Set-Content "$root/extra-presses.json" -Encoding utf8
    if ($LASTEXITCODE) {throw 'Extra room press measurement failed'}
    $group = Get-Content -LiteralPath "$root/participants.json" -Raw | ConvertFrom-Json -Depth 64
    if (!$group.ok -or $group.participants -ne 21 -or $group.extra_play_ms -lt 30000 -or $group.press_us.Count -ne 19) {throw 'Unexpected participant report'}
    foreach ($trial in 'auto-library','library-resize','faders','midi-learn','diagnostics','services','beatport','group','tracklist','tempo','clock-rates','motion','wave-pixels','pressure','updates') {
        $extra = @()
        if ($trial -eq 'clock-rates') { $extra = @('--loaded') }
        if ($trial -eq 'updates') { $extra = @($buildRoot) }
        python -B "Tests/$trial.py" "$root/$trial" $app @extra
        if ($LASTEXITCODE) {throw "Player regression in $trial. See $root/$trial"}
    }
}
if ($Doubles) {
    foreach ($type in 'beat','manual','controller') {
        $flags = @('--room')
        if ($type -eq 'beat') { $flags += '--beats' }
        if ($type -eq 'controller') { $flags += '--flx10' }
        python -B Tests/live-pair.py "$root/$type" $app @flags
        if ($LASTEXITCODE) { throw "Double failed in $type. See $root/$type" }
    }
}
if ($Sets) {
    foreach ($timing in 'manual','beat') {
        $flags = @()
        if ($timing -eq 'beat') { $flags += '--beats' }
        python -B Tests/long-set.py "$root/solo-$timing" $app --solo @flags
        if ($LASTEXITCODE) {throw "Solo rehearsal failed. See $root/solo-$timing"}
        python -B Tests/long-set.py "$root/shared-$timing" $app --room @flags
        if ($LASTEXITCODE) {throw "Shared rehearsal failed. See $root/shared-$timing"}
    }
    foreach ($mode in 'short','extra') {
        python -B Tests/long-set.py "$root/shared-$mode" $app --room "--$mode-buffer"
        if ($LASTEXITCODE) {throw "$mode buffer rehearsal failed. See $root/shared-$mode"}
    }
}
& "$app/Verify.ps1"
$lab = & "$PSScriptRoot/lab-app.ps1"
Copy-Item -LiteralPath "$lab/Crate" -Destination "$app/Crate" -Recurse
"Verified isolated Windows app and private loopback in $root. Physical tests remain open."
