. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
cargo build --locked --offline --release --workspace --bin pair-test
if ($LASTEXITCODE -ne 0) {throw 'Pair build failed'}
$crate = & "$PSScriptRoot/lab-app.ps1" -AudioOnly
& target/release/pair-test.exe $crate "$buildRoot/Evidence/Pair"
if ($LASTEXITCODE -ne 0) {throw 'Pair test failed'}
Get-Content "$buildRoot/Evidence/Pair/Host.txt","$buildRoot/Evidence/Pair/Friend.txt"
