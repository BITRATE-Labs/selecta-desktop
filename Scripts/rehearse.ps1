param(
    [ValidateSet('solo','room')] [string] $Mode = 'room',
    [ValidateSet(48,150,870)] [int] $Bars = 870,
    [int] $Speed = 1,
    [string] $Run = '',
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Trial,
    [switch] $Built
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
$Mode = $Mode.ToLowerInvariant()
if (!$Run) { $Run = "$Mode-$Bars-$(Get-Date -Format yyyyMMdd-HHmmss)" }
if ($Run -notmatch '^[a-zA-Z0-9_-]+$') { throw 'Run must be a simple folder name' }
$root = Join-Path 'work' $Run
if (Test-Path -LiteralPath $root) {throw 'Use a fresh run directory'}
if (!$Built) {
    cargo build --offline --release --bin rehearse
    if ($LASTEXITCODE -ne 0) {throw 'Build failed'}
}
New-Item -ItemType Directory -Path $root | Out-Null
$program = Join-Path $root 'rehearse.exe'
Copy-Item -LiteralPath 'target/release/rehearse.exe' -Destination $program
Get-FileHash -Algorithm SHA256 -LiteralPath $program | Select-Object -ExpandProperty Hash | Set-Content (Join-Path $root 'harness.sha256')
$crate = if ($Trial) { "work/$Trial/Selecta/Crate" } else { & "$PSScriptRoot/lab-app.ps1" -AudioOnly }
& $program $crate $root $Mode $Bars $Speed *> (Join-Path $root 'run.log')
Get-Content (Join-Path $root 'run.log')
if ($LASTEXITCODE -ne 0) { throw 'Rehearsal failed' }
$who = if ($Mode -eq 'solo') { 'Solo' } else { 'Host','Friend' }
foreach ($role in $who) {
    node Tests/signal.mjs $crate $root $role
    if ($LASTEXITCODE -ne 0) { throw "Signal check failed for $role" }
}
if ($Mode -ne 'solo') {
    $a = (Get-FileHash -LiteralPath "$root/Host/master.wav").Hash
    $b = (Get-FileHash -LiteralPath "$root/Friend/master.wav").Hash
    if ($a -ne $b) { throw 'Local master recordings differ' }
    "Matched local recordings $a"
}
"Verified $root"
