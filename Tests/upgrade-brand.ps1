# Exercise the first renamed installer in a fresh project directory, without
# installing a second copy into the user's real Start menu or registry.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Run,
    [string]$Legacy='outputs/v0.6.0/SecondRise',
    [string]$Compiler
)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
if (!$Compiler) {
    $Compiler=(Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
    if (!$Compiler) { $Compiler="$env:LOCALAPPDATA/tauri/NSIS/makensis.exe" }
}
if (Test-Path -LiteralPath "work/$Run") {throw 'Choose a new rehearsal folder'}
$root=(New-Item -ItemType Directory -Path "work/$Run").FullName
if ((Split-Path -Parent $root) -ne (Resolve-Path work).Path -or (Get-Item $root).LinkType){throw 'Unexpected rehearsal location'}
$build=& ./Scripts/release-path.ps1
$version=(Get-Content -LiteralPath package.json -Raw |ConvertFrom-Json).version
$current=(Resolve-Path "$build/Selecta/Selecta.exe").Path
$old=(Resolve-Path "$Legacy/SecondRise.exe").Path
$prior=(Get-Item -LiteralPath $old).VersionInfo.ProductVersion
if ([version]$prior -ge [version]$version -or (Get-Item -LiteralPath $current).VersionInfo.ProductVersion -ne $version){ throw 'Unexpected package versions' }
$program=New-Item -ItemType Directory -Path "$root/Programs/Second Rise"
$profile=New-Item -ItemType Directory -Path "$root/Second Rise/Data"
Copy-Item -LiteralPath $old -Destination "$program/SecondRise.exe"
"Second Rise $prior" | Set-Content -Encoding ascii -LiteralPath "$program/SecondRise.install"
"Uninstaller" | Set-Content -LiteralPath "$program/Uninstall.exe"
"Original shortcut" | Set-Content -LiteralPath "$root/Second Rise.lnk"
New-Item -Type Directory -Path "$profile/WebView","$profile/Takes/example" | Out-Null
@('collection.json','decks.json','WebView/fixture','Takes/example/master.wav') | ForEach-Object {
    [IO.File]::WriteAllText("$profile/$_",[guid]::NewGuid().ToString())
}
function Get-RehearsalHash([string] $Directory) {
    if (!(Test-Path $Directory)){throw 'Missing profile'}
    @(Get-ChildItem -LiteralPath $Directory -Recurse -File | Sort-Object FullName | Get-FileHash | Select-Object -ExpandProperty Hash) -join ','
}
$hash=Get-RehearsalHash "$profile"
$setup="$root\UpgradeRehearsal.exe"
@('SetOutPath "$Pending"',('File /oname=Selecta.exe "'+$current+'"')) | Set-Content -LiteralPath "$root\install.nsh" -Encoding utf8BOM
'; Executable only for this test.' | Set-Content -LiteralPath "$root\remove.nsh" -Encoding utf8BOM
& $Compiler /V2 "/DREHEARSAL=$root" "/DRELEASE=$version" "/DAPP_ICON=$PWD\src-tauri\icons\mark.ico" "/DINSTALL_FILES=$root\install.nsh" "/DREMOVE_FILES=$root\remove.nsh" /DSIZE_KIB=20480 "/DARTIFACT=$setup" "Scripts/Windows/Selecta.nsi"
if($LASTEXITCODE) {throw 'Could not compile isolated setup'}
function Invoke-RehearsalSetup([int] $Expected) {
    $rc=(Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
    if($rc -ne $Expected) {throw "Installer returned $rc instead of $Expected"}
}
$busy=[IO.File]::Open("$program/SecondRise.exe","Open","Read","Read")
try {Invoke-RehearsalSetup 5} finally {$busy.Dispose()}
$second=New-Item -Type Directory -Path "$root/Selecta/Data"
'Other library'|Set-Content -LiteralPath "$second/keep.txt"
Invoke-RehearsalSetup 3
if ((Get-RehearsalHash "$profile") -ne $hash -or (Get-Content -LiteralPath "$second/keep.txt") -ne 'Other library'){throw 'Collision changed one of the profiles'}
Rename-Item -LiteralPath $second.FullName -NewName Independent
Invoke-RehearsalSetup 0
$new="$root/Programs/Selecta"
if ((Get-RehearsalHash "$root/Selecta/Data") -ne $hash -or (Test-Path -LiteralPath $profile.FullName)){throw 'Profile preservation failed'}
if ((Get-FileHash "$new/Selecta.exe").Hash -ne (Get-FileHash $current).Hash){throw 'Incorrect program'}
if ((Get-FileHash "$new.before-$version/SecondRise.exe").Hash -ne (Get-FileHash $old).Hash){throw 'Missing prior program'}
$target=(New-Object -ComObject WScript.Shell).CreateShortcut("$root/Selecta.lnk").TargetPath
if($target -ne [IO.Path]::GetFullPath("$new/Selecta.exe") -or (Test-Path -LiteralPath "$root/Second Rise.lnk")){throw "Shortcut mismatch"}
Invoke-RehearsalSetup 3
"PASS $prior to $version. In-use and conflicting profile refusals, original files, new shortcut, backup and duplicate refusal."
