# All test input goes to a new --lab profile. Never open a MIDI port or
# route a microphone, real outputs or an existing user profile in this run.
param(
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Run = '',
    [string] $App = '',
    [string] $Spec = '',
    [switch] $Paced,
    [switch] $Live
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if (!$App) { $App = & "$PSScriptRoot/lab-app.ps1" }
if (!$Run) { $Run = "controller-$(Get-Date -Format yyyyMMddHHmmss)" }
$folder = Join-Path $PWD "work/$Run"
$appRoot = (Resolve-Path -LiteralPath $App).Path
$crate = Join-Path $appRoot 'Crate'
foreach ($file in @("$appRoot/Selecta.exe", "$crate/crate.json", 'target/release/replay-check.exe', 'target/release/part-check.exe')) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file. Prepare the app and release verification binaries first." }
}
if ($Spec) { $Spec = (Resolve-Path -LiteralPath $Spec).Path }
foreach ($path in @($folder,"$folder-room","$folder-live")) {
    if (Test-Path -LiteralPath $path) { throw "Use a fresh name. Found $path" }
}
New-Item -ItemType Directory -Path $folder | Out-Null
$exeHash = (Get-FileHash -LiteralPath "$appRoot/Selecta.exe").Hash
$exeHash | Set-Content "$folder/executable.sha256" -Encoding ascii
if ($Spec) {
    node Tests/official-midi.mjs "$Spec" | Out-File "$folder/e1-audit.json" -Encoding ascii
    if ($LASTEXITCODE) { throw 'Official address comparison failed' }
}
cargo test --offline --locked --target-dir target/verify -p selecta-desktop flx10_jumps_reach_the_right_playhead_once_per_hit -- --nocapture 2>&1 | Out-File "$folder/jumps.log" -Encoding utf8
if ($LASTEXITCODE -or !(Select-String -LiteralPath "$folder/jumps.log" -SimpleMatch '160 changes and no starts' -Quiet)) { throw 'Playhead test failed' }
& target/release/part-check.exe "$crate" "$folder/Parts"
if ($LASTEXITCODE) { throw 'Part render failed' }
node Tests/parts-reel.mjs "$folder/Parts" "$crate"
if ($LASTEXITCODE) { throw 'Part comparison failed' }
python -X utf8 Tests/layout.py "$folder" "$appRoot" flx10 flx10-resume flx10-plus flx10-restart flx-models flx-models-resume
if ($LASTEXITCODE) { throw "Controller UI or replay failure in $folder" }
python -X utf8 Tests/controller-room.py "$folder-room" "$appRoot"
if ($LASTEXITCODE) { throw "Reconnect failure in $folder-room" }
if ($Live) {
    python -X utf8 Tests/live-pair.py "$folder-live" "$appRoot" --flx10
    if ($LASTEXITCODE) { throw "Real-time double failure in $folder-live" }
}
if ($Paced) {
    $oldCrate = $env:SELECTA_DESKTOP_TIMING_CRATE
    $oldReport = $env:SELECTA_DESKTOP_TIMING_REPORT
    $oldPress = $env:SELECTA_DESKTOP_MIDI_TIMING_REPORT
    try {
        $env:SELECTA_DESKTOP_TIMING_CRATE = $crate
        $env:SELECTA_DESKTOP_TIMING_REPORT = "$folder/Parts/paced.json"
        cargo test --locked --offline --release -p selecta-desktop --bin selecta-desktop audio::asio::timing::paced_four_channel_callback -- --ignored --exact --nocapture
        if ($LASTEXITCODE -or !(Test-Path -LiteralPath $env:SELECTA_DESKTOP_TIMING_REPORT)) { throw 'Virtual callback timing check failed' }
        $env:SELECTA_DESKTOP_MIDI_TIMING_REPORT = "$folder/software-press.json"
        cargo test --locked --offline --release -p selecta-desktop --bin selecta-desktop desk::catalog::tests::midi_latency::press_to_virtual_headphones -- --ignored --exact --nocapture
        if ($LASTEXITCODE -or !(Test-Path -LiteralPath $env:SELECTA_DESKTOP_MIDI_TIMING_REPORT)) { throw 'Virtual cue timing check failed' }
        node Tests/controller-timing.mjs "$folder/software-press.json" "$folder/Parts/paced.json" | Out-File "$folder/timing.json" -Encoding ascii
        if ($LASTEXITCODE) { throw 'Inconsistent timing data' }
    } finally {
        $env:SELECTA_DESKTOP_MIDI_TIMING_REPORT = $oldPress
        $env:SELECTA_DESKTOP_TIMING_CRATE = $oldCrate
        $env:SELECTA_DESKTOP_TIMING_REPORT = $oldReport
    }
}
if ((Get-FileHash -LiteralPath "$appRoot/Selecta.exe").Hash -ne $exeHash) { throw 'Executable changed during test' }
"Verified controller software for $exeHash. See $folder and $folder-room. Physical results remain unverified."
