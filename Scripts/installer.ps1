# Package only the verified release list. All music and runtime files work offline.
param(
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Trial,
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Rehearsal,
    [switch] $Seed,
    [string] $Compiler
)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if ($Seed -and (!$Trial -or !$Rehearsal)) {throw 'An older build is only allowed as a local rehearsal seed'}
if (!$Compiler) {
    $Compiler = (Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
    if (!$Compiler) { $Compiler = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe" }
}
if (!(Test-Path -LiteralPath $Compiler)) {throw 'Install NSIS 3 or pass -Compiler with the path to makensis.exe'}
$rel = if ($Trial) { (Resolve-Path "work/$Trial").Path } else { (Resolve-Path $buildRoot).Path }
$dir = Join-Path $rel 'Selecta'
$release = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
if ($release -notmatch '^\d+\.\d+\.\d+$' -or (Get-Content package.json -Raw | ConvertFrom-Json).version -ne $release) {throw 'Build version mismatch'}
$validation = if ($Trial) { ./Scripts/verify-archive.ps1 -Trial $Trial } else { ./Scripts/verify-archive.ps1 }
$archive = $validation | ConvertFrom-Json
if ($Seed) {
    if ($archive.appVersion -notmatch '^\d+\.\d+\.\d+$' -or [version]$archive.appVersion -ge [version]$release) {throw 'Select an older test package'}
    $release = $archive.appVersion
} elseif ($archive.appVersion -ne $release) {throw 'The app and setup versions disagree'}
$files = @('SHA256SUMS.txt') + @(Get-Content -LiteralPath "$dir/SHA256SUMS.txt" | ForEach-Object { $_.Substring(66).Replace('/','\') })
if ($files.Count -ne $archive.matchedEntries) {throw 'Installer manifest mismatch'}
$stage = (New-Item -ItemType Directory -Path "work/nsis-$([guid]::NewGuid())").FullName
$payload = Join-Path $stage 'install.nsh'
$cleanup = Join-Path $stage 'remove.nsh'
$names = foreach ($name in $files) {
    if ($name.Contains('..') -or $name -notmatch '^(?:(?:OpenVR|StemEngine|Notices|docs|Crate|Example)\\)?[a-zA-Z0-9][a-zA-Z0-9._ -]*$') {throw "Invalid package name $name"}
    $sub = Split-Path -Parent $name
    if ($sub) { 'SetOutPath "$Pending\' + $sub + '"' } else { 'SetOutPath "$Pending"' }
    'File "' + $dir + '\' + $name + '"'
}
$names | Set-Content -LiteralPath $payload -Encoding utf8BOM
$remove = foreach ($name in $files) {
    if ($name -ne 'Selecta.exe') {'Delete "$INSTDIR\' + $name + '"'}
}
foreach ($sub in 'OpenVR','StemEngine','Notices','docs','Crate','Example') {$remove += 'RMDir "$INSTDIR\' + $sub + '"'}
$remove | Set-Content -LiteralPath $cleanup -Encoding utf8BOM
$setup = Join-Path $rel "Selecta-$release-x64-Setup.exe"
$params = @('/V2',"/DRELEASE=$release","/DAPP_ICON=$PWD\src-tauri\icons\mark.ico","/DINSTALL_FILES=$payload","/DREMOVE_FILES=$cleanup","/DSIZE_KIB=$([Math]::Ceiling($archive.unpackedBytes/1024))")
if ($Rehearsal) {
    $check = (New-Item -ItemType Directory -Path "work/$Rehearsal" -Force).FullName
    if ((Split-Path -Parent $check) -ne (Resolve-Path work).Path -or (Get-Item $check).LinkType) {throw 'Use an isolated project folder'}
    $params += "/DREHEARSAL=$check"
    $setup = Join-Path $check $(if ($Seed) { 'DryRunSeed.exe' } else { 'DryRunSetup.exe' })
}
if (Test-Path -LiteralPath $setup) {throw "Preserve the existing installer. Choose a new release directory."}
& $Compiler @params "/DARTIFACT=$setup" "Scripts/Windows/Selecta.nsi"
if ($LASTEXITCODE -ne 0) {throw "makensis failed ($LASTEXITCODE)"}
$hash = (Get-FileHash -LiteralPath $setup).Hash
"$hash  $([IO.Path]::GetFileName($setup))" | Set-Content "$setup.sha256" -Encoding ascii
"Windows setup $setup $hash"
