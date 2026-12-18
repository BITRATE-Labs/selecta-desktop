# Keep audio fixtures out of both release formats. Only --lab reads them.
param([switch] $AudioOnly)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$release = & "$PSScriptRoot/release-path.ps1"
$name = Split-Path -Leaf $release
if ($name -notmatch '^v\d+\.\d+\.\d+$') {throw 'Unexpected release name'}
$lab = Join-Path $PWD "work/lab-$name/Selecta"
if (Test-Path -LiteralPath "$lab/Data") {throw 'Use a test directory without a personal profile'}
$fixture = Join-Path $lab 'Crate'
if (!(Test-Path -LiteralPath "$fixture/crate.json")) {
    cargo build --locked --offline --release --bin crate-maker
    if ($LASTEXITCODE) {throw 'Could not build the audio fixture generator'}
    New-Item -ItemType Directory -Path $fixture -Force | Out-Null
    & target/release/crate-maker.exe $fixture | Out-Host
    if ($LASTEXITCODE) {throw 'Could not create the audio fixtures'}
}
if ($AudioOnly) {return $fixture}
$package = "$release/Selecta"
if (!(Test-Path -LiteralPath "$package/Selecta.exe")) {throw 'Build the package first'}
if (!(Test-Path -LiteralPath "$fixture/studies.json")) {
    & target/release/study-maker.exe $fixture | Out-Host
    if ($LASTEXITCODE) {throw 'Could not build the playlist fixtures'}
}
# Use the verified inventory, so a local Data directory is never copied.
foreach ($row in Get-Content -LiteralPath "$package/SHA256SUMS.txt") {
    if ($row -notmatch '^[a-fA-F0-9]{64}  ([\w .-]+(?:/[\w .-]+)?)$' -or $row.Contains('..')) {throw 'Invalid test manifest'}
    $item = $Matches[1]
    $path = Join-Path $lab $item
    New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
    Copy-Item -LiteralPath "$package/$item" -Destination $path
}
Copy-Item -LiteralPath "$package/SHA256SUMS.txt" -Destination $lab
return $lab
