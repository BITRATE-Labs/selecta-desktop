# Run after a finished rehearsal. Keeps the Node capture analysis and local
# history playback comparison separate.
param(
    [Parameter(Mandatory)][string] $Run,
    [ValidateSet('Solo','Host','Friend')][string] $Role = 'Solo'
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if ($Run -notmatch '^[a-zA-Z0-9_-]+$') {throw 'Use a simple run name'}
$root = Join-Path 'work' $Run
$case = Join-Path $root $Role
$crate = & "$PSScriptRoot/lab-app.ps1" -AudioOnly
node Tests/signal.mjs $crate $root $Role
if ($LASTEXITCODE -ne 0) {throw 'Signal check failed'}
& target/release/replay-check.exe $crate $case "$case/replayed.json"
if ($LASTEXITCODE -ne 0) {throw 'Replay comparison failed'}
