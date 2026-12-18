# Render only this project's two generated SVG diagrams. Each invocation
# uses a disposable, local browser data folder, separate from the desktop.
param([Parameter(Mandatory)][ValidateSet('Double','Set')] [string] $Plot)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
$root = Join-Path $PWD "$buildRoot/Evidence"
if ($Plot -eq 'Double') {
    node Scripts/score.mjs
    $file = Join-Path $root 'DoubleFriend/double'
    $width = 1350
    $height = 690
} else {
    node Scripts/set-map.mjs
    $file = Join-Path $root 'LocalTool/set-map'
    $width = 1440
    $height = 940
}
if ($LASTEXITCODE) { throw 'Could not build diagram from recorded signals' }
$edge = @(
    "${env:ProgramFiles(x86)}/Microsoft/Edge/Application/msedge.exe"
    "$env:ProgramFiles/Microsoft/Edge/Application/msedge.exe"
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$edge) {throw "Edge is needed to create a PNG. The source diagram is at $file.svg"}
$profile = Join-Path $PWD "work/plot-$([guid]::NewGuid())"
$uri = [uri]::new((Resolve-Path -LiteralPath "$file.svg").Path).AbsoluteUri
$flags = @(
    '--headless','--disable-gpu','--hide-scrollbars','--no-first-run',
    '--disable-sync','--disable-extensions','--no-default-browser-check',
    '--disable-background-networking','--disable-component-update',
    '--force-device-scale-factor=1',"--window-size=$width,$height",
    "--user-data-dir=`"$profile`"","--screenshot=`"$profile.png`"","`"$uri`""
)
$job = Start-Process -FilePath $edge -WindowStyle Hidden -ArgumentList $flags -Wait -PassThru
if ($job.ExitCode -or !(Test-Path -LiteralPath "$profile.png")) {throw "Could not render $file.svg"}
$png = [IO.File]::ReadAllBytes("$profile.png")
function Read-PlotDimension([int]$offset) {
    [Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($png,$offset))
}
if ((Read-PlotDimension 16) -ne $width -or (Read-PlotDimension 20) -ne $height) {throw 'Unexpected image size'}
Copy-Item -LiteralPath "$profile.png" -Destination "$file.png"
"Rendered $file.png"
