. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$env:CARGO_TARGET_DIR = Join-Path $PWD 'target/verify'
if (!(Test-Path 'dist/index.html')) {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' }
}
node Scripts/check.mjs
if ($LASTEXITCODE -ne 0) { throw 'Check failed' }
