# Setup and the uninstaller must see a Selecta that runs from Versions, such
# as the tray icon. Rehearsal builds only: no registry, Start menu or profile.
param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Run,[string]$Compiler)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
if (!$Compiler) {
    $Compiler=(Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
    if (!$Compiler) { $Compiler="$env:LOCALAPPDATA/tauri/NSIS/makensis.exe" }
}
if (Test-Path -LiteralPath "work/$Run") {throw 'Choose a new rehearsal folder'}
$root=(New-Item -ItemType Directory -Path "work/$Run").FullName
if ((Split-Path -Parent $root) -ne (Resolve-Path work).Path){throw 'Unexpected rehearsal location'}
$program="$root/Programs/Selecta"
$old="$program/Versions/$('a'*64)"
$data="$root/Selecta/Data"
New-Item -ItemType Directory -Path $old,$data | Out-Null
# A stand-in for the installed 0.0.1 program. It is never started.
@('Unicode True','Name "Stub"',"OutFile `"$program\Selecta.exe`"",'VIProductVersion "0.0.1.0"',
  'VIAddVersionKey /LANG=1033 "FileVersion" "0.0.1.0"','VIAddVersionKey /LANG=1033 "ProductName" "Stub"',
  'VIAddVersionKey /LANG=1033 "FileDescription" "Stub"','VIAddVersionKey /LANG=1033 "LegalCopyright" "Stub"',
  'Section','SectionEnd') | Set-Content -LiteralPath "$root/stub.nsi" -Encoding utf8BOM
& $Compiler /V2 "$root/stub.nsi"
if($LASTEXITCODE) {throw 'Could not compile the stand-in'}
Copy-Item -LiteralPath "$program/Selecta.exe" -Destination "$old/Selecta.exe"
'Selecta 0.0.1' | Set-Content -Encoding ascii -LiteralPath "$program/Selecta.install"
'Uninstaller','Shortcut' | ForEach-Object -Begin {$to="$program/Uninstall.exe","$root/Selecta.lnk";$i=0} -Process {
    Set-Content -LiteralPath $to[$i++] -Value $_
}
@('SetOutPath "$Pending"',"File /oname=Selecta.exe `"$old\Selecta.exe`"") | Set-Content -LiteralPath "$root/install.nsh" -Encoding utf8BOM
'; Nothing else was packed.' | Set-Content -LiteralPath "$root/remove.nsh" -Encoding utf8BOM
$setup="$root\Setup.exe"
& $Compiler /V2 "/DREHEARSAL=$root" /DRELEASE=0.0.2 "/DAPP_ICON=$PWD\src-tauri\icons\mark.ico" "/DINSTALL_FILES=$root\install.nsh" "/DREMOVE_FILES=$root\remove.nsh" /DSIZE_KIB=1 "/DARTIFACT=$setup" "Scripts/Windows/Selecta.nsi"
if($LASTEXITCODE) {throw 'Could not compile isolated setup'}
function Invoke-Step([string] $File, [string] $Arguments) {
    (Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -Wait -PassThru).ExitCode
}
# Selecta opens its lock file this way and keeps it open while it runs.
function Open-Lock { [IO.File]::Open("$data/window.lock",'OpenOrCreate','Write','ReadWrite,Delete') }

$lock=Open-Lock
try {$rc=Invoke-Step $setup '/S'} finally {$lock.Dispose()}
if ($rc -ne 5 -or (Test-Path -LiteralPath "$program.before-0.0.2")) {throw "Setup changed a running Selecta ($rc)"}
# The lock file stays behind after Selecta quits. That alone must not refuse.
$rc=Invoke-Step $setup '/S'
if ($rc -ne 0 -or (Test-Path -LiteralPath $old) -or (Test-Path -LiteralPath "$program.before-0.0.2")) {throw "Setup refused a closed Selecta ($rc)"}
$remove="/S _?=$([IO.Path]::GetFullPath($program))"
$lock=Open-Lock
try {$rc=Invoke-Step "$program/Uninstall.exe" $remove} finally {$lock.Dispose()}
if ($rc -eq 0 -or !(Test-Path -LiteralPath "$program/Selecta.exe") -or !(Test-Path -LiteralPath "$program/Selecta.install")) {
    throw "The uninstaller removed a running Selecta ($rc)"
}
$rc=Invoke-Step "$program/Uninstall.exe" $remove
if ($rc -ne 0 -or (Test-Path -LiteralPath "$program/Selecta.exe") -or !(Test-Path -LiteralPath "$data/window.lock")) {
    throw "Uninstall of a closed Selecta failed ($rc)"
}
'PASS Setup and the uninstaller refuse while Selecta runs from Versions, then work once it quits.'
