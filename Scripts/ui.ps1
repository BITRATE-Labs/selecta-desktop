param([string] $RunName = '', [switch] $Probe, [string] $App = '', [string] $UpgradeFrom = '')
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if (!$App) { $App = & "$PSScriptRoot/lab-app.ps1" }
if (!$RunName) { $RunName = "ui-$(Get-Date -Format yyyyMMdd-HHmmss)" }
if ($RunName -notmatch '^[a-zA-Z0-9_-]+$') {throw 'Use a simple trial name'}
$dir = Join-Path 'work' $RunName
if (Test-Path -LiteralPath $dir) {throw 'Choose a fresh trial name'}
$inputPath = Join-Path $dir 'Input'
New-Item -ItemType Directory -Path $inputPath | Out-Null
$source = Join-Path $App 'Crate/Selecta Lab - Thread the Rain.wav'
$exe = Join-Path $App 'Selecta.exe'
$firstExe = $exe
if ($UpgradeFrom) {
    $firstExe = Join-Path $UpgradeFrom 'Selecta.exe'
    $prior = (Get-FileHash -LiteralPath $firstExe).Hash
    $current = (Get-FileHash -LiteralPath $exe).Hash
    if ($prior -eq $current) {throw 'An upgrade requires two different builds'}
}
ffmpeg -v error -nostdin -i $source -t 9 -ar 44100 -metadata title='Paper Windows' -metadata artist='Rain study' -metadata TBPM='174' -metadata TKEY='Dm' -c:a libmp3lame -b:a 192k "$inputPath/MP3-study.mp3"
if ($LASTEXITCODE -ne 0) {throw 'MP3 fixture failed'}
ffmpeg -v error -nostdin -i $source -t 7 -ac 1 -metadata TITLE='Paper Echo' -metadata ARTIST='Rain study' -metadata BPM='174' -metadata INITIALKEY='Dm' "$inputPath/FLAC-study.flac"
if ($LASTEXITCODE -ne 0) {throw 'FLAC fixture failed'}
ffmpeg -v error -nostdin -i $source -t 6 -ar 48000 "$inputPath/Rain study - Paper Reed.wav"
if ($LASTEXITCODE -ne 0) {throw 'WAV fixture failed'}
python Tests/ui.py $dir fresh $firstExe
if ($LASTEXITCODE -ne 0) {throw 'Fresh profile check failed'}
if ($UpgradeFrom) {
    $history = @(Get-ChildItem -LiteralPath "$dir/Takes" -Recurse -File |
        Where-Object Name -In 'take.json','moves.jsonl','levels.jsonl','display.jsonl','moves.jsonl.gz','levels.jsonl.gz','display.jsonl.gz','master.wav' |
        Get-FileHash)
    if ($history.Count -lt 4) {throw 'The earlier build did not create a replay'}
}
python Tests/ui.py $dir resume $exe
if ($LASTEXITCODE -ne 0) {throw 'Restart or retry check failed'}
if ($UpgradeFrom) {
    foreach ($file in $history) {
        if ((Get-FileHash -LiteralPath $file.Path).Hash -ne $file.Hash) {
            throw "Review changed a file in the original recording. Check $($file.Path)"
        }
    }
    $resumed = Get-Content -LiteralPath "$dir/resume.json" -Raw | ConvertFrom-Json
    if (!$resumed.ok -or $resumed.retry[0][1] -ne 6000 -or $resumed.saved.Count -lt 2) {
        throw 'Expected a second recording at the saved cue after the upgrade'
    }
    [ordered]@{ previous = $prior; current = $current; originalFilesUnchanged = $history.Count
        recordings = $resumed.saved.Count; startFrame = $resumed.retry[0][1]
        entries = @($resumed.first.at, $resumed.second)
    } | ConvertTo-Json | Set-Content -LiteralPath "$dir/upgrade.json" -Encoding utf8
}
node Tests/display.mjs $dir
if ($LASTEXITCODE -ne 0) {throw 'Screen match failed'}
$reference = "$buildRoot/Evidence/DoubleFriend/Friend"
if (Test-Path -LiteralPath "$reference/verified.json") {
    node Tests/timeline.mjs $dir $reference
    if ($LASTEXITCODE -ne 0) {throw 'Export and measured master differ'}
} else {
    Write-Warning 'Independent example measurements unavailable. Export comparison skipped.'
}
if ($Probe) {
    python Tests/ui.py "$dir/silent-probe" probe $exe
    if ($LASTEXITCODE -ne 0) {throw 'Silent device probe failed'}
}
"Verified $dir"
