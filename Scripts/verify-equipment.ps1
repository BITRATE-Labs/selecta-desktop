# Build the optional measurement kit under a fresh work folder.
# Only generated local inputs are used. No system or user profile is opened.
param(
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Run = '',
    [string]$PadLog = '',
    [string]$App = ''
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if (!$App) { $App = & "$PSScriptRoot/lab-app.ps1" }
if (!$PadLog) { $PadLog = "$buildRoot/Evidence/ControllerPlus/Checks/FLX10-1.json" }
$ErrorActionPreference = 'Stop'
if (!$Run) { $Run = "equipment-$(Get-Date -Format yyyyMMddHHmmss)" }
$root = Join-Path $PWD "work/$Run"
if (Test-Path -LiteralPath $root) { throw 'Choose a fresh equipment run name.' }
$kit = Join-Path $root 'Equipment'
New-Item -ItemType Directory -Path "$kit/Probe" | Out-Null
cargo build --locked --offline --release -p selecta-engine --bin selecta-measure
if ($LASTEXITCODE) {throw 'Meter build failed'}
Copy-Item -LiteralPath 'target/release/selecta-measure.exe' -Destination "$kit/SelectaMeasure.exe"
Copy-Item -LiteralPath 'Scripts/check-jumps.ps1','Scripts/measure-press.ps1','Tests/blank-press-log.csv','Hardware.md' -Destination $kit
# The controller form is always a blank generated copy. Existing filled forms
# in the release folder are never used as input.
python -X utf8 Scripts/controller-card.py --run $Run
if ($LASTEXITCODE) {throw 'Blank controller checklist failed'}
Copy-Item -LiteralPath "$root/DDJ-FLX10.pdf" -Destination $kit
# The kit includes the latest controller instructions alongside its hardware checklist.
Copy-Item -LiteralPath 'DDJ-FLX10.md' -Destination $kit
New-Item -ItemType Directory -Path "$kit/Notices" | Out-Null
Copy-Item -LiteralPath "$App/Notices/Libraries.json","$App/Notices/License texts.txt" -Destination "$kit/Notices"
& "$kit/SelectaMeasure.exe" --tone "$kit/Probe/Cue test.wav"
if ($LASTEXITCODE) {throw 'Probe generation failed'}
python -X utf8 Tests/measure.py "$root/captures" "$kit/SelectaMeasure.exe"
if ($LASTEXITCODE) {throw 'WAV comparison failed'}
if ((Get-FileHash -LiteralPath "$root/captures/Cue test.wav").Hash -ne (Get-FileHash -LiteralPath "$kit/Probe/Cue test.wav").Hash) {throw 'Probe changed'}
Copy-Item -LiteralPath "$root/captures/meter.json" -Destination $root
& ./Tests/press-log.ps1
foreach ($case in 'ok','slow','bad') {
    $report = & "$kit/measure-press.ps1" -Log "$root/captures/$case-48000.csv"
    if ($report.passed -ne ($case -eq 'ok')) { throw 'Arithmetic discrepancy' }
}
& ./Tests/check-jumps.ps1 -Log $PadLog -Trial "$root/damaged.json" | Set-Content -Encoding ascii "$root/pad-log.json"
$summary = & "$kit/check-jumps.ps1" -Log $PadLog -Json | ConvertFrom-Json
if (!$summary.Simulated -or $summary.Clean -ne 128) { throw 'Pad check failed' }
$files = @('DDJ-FLX10.pdf','DDJ-FLX10.md','Hardware.md','check-jumps.ps1','measure-press.ps1',
    'SelectaMeasure.exe','Probe/Cue test.wav','blank-press-log.csv','Notices/Libraries.json','Notices/License texts.txt')
$sum = foreach ($name in $files) {
    $hash = (Get-FileHash -LiteralPath "$kit/$name" -Algorithm SHA256).Hash
    "$hash  $name"
}
$sum | Set-Content "$kit/SHA256SUMS.txt" -Encoding ascii
$files += 'SHA256SUMS.txt'
$zip = Join-Path $root 'FLX10-checks.zip'
$archive = [IO.Compression.ZipFile]::Open($zip,'Create')
try {
    foreach ($name in $files) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,"$kit/$name","Equipment/$name",'Optimal') | Out-Null
    }
} finally { $archive.Dispose() }
[IO.Compression.ZipFile]::ExtractToDirectory($zip,"$root/unpacked")
foreach ($name in $files) {
    if ((Get-FileHash -LiteralPath "$kit/$name").Hash -ne (Get-FileHash -LiteralPath "$root/unpacked/Equipment/$name").Hash) {
        throw "Archive mismatch $name"
    }
}
$sha = (Get-FileHash -LiteralPath $zip).Hash
"$sha  FLX10-checks.zip" | Set-Content "$root/FLX10-checks.sha256" -Encoding ascii
"Verified local kit $zip $sha"
