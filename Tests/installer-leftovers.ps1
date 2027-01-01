# Setup and the uninstaller remove earlier versions, and nothing else. Stand-in
# programs in a disposable folder, with a disposable registry key.
param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Run,[string]$Compiler)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
if (!$Compiler) {
    $Compiler=(Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
    if (!$Compiler) { $Compiler="$env:LOCALAPPDATA/tauri/NSIS/makensis.exe" }
}
if (Test-Path -LiteralPath "work/$Run") {throw 'Choose a new rehearsal folder'}
$top=(New-Item -ItemType Directory -Path "work/$Run").FullName
if ((Split-Path -Parent $top) -ne (Resolve-Path work).Path){throw 'Unexpected rehearsal location'}
$key="Software\Selecta-test-$([guid]::NewGuid().ToString('N'))"
$hash=('a'*64),('b'*64)

function Assert([bool]$Right, [string]$What) { if (!$Right) {throw $What} }
function Test-There([string]$Path) { Test-Path -LiteralPath $Path }
function Invoke-Step([string]$File, [string]$Arguments='/S') {
    (Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -Wait -PassThru).ExitCode
}
function New-Files([string]$Folder, [string[]]$Names) {
    foreach ($name in $Names) { New-Item -ItemType File -Force -Path "$Folder/$name" -Value $name | Out-Null }
}
# Each case gets its own folder, because setup knows its folder by heart.
function New-Case([string]$Name) {
    $script:root="$top\$Name"
    $script:programs="$root\Programs"
    $script:program="$programs\Selecta"
    New-Files "$root/Selecta/Data" 'Keep.txt'
    foreach ($version in '0.0.1','0.0.2') {
        New-Files "$root/$version" 'LICENSE'
        @('Unicode True','Name "Stub"',"OutFile `"$root\$version\Selecta.exe`"","VIProductVersion `"$version.0`"",
          "VIAddVersionKey /LANG=1033 `"FileVersion`" `"$version.0`"",'VIAddVersionKey /LANG=1033 "ProductName" "Stub"',
          'VIAddVersionKey /LANG=1033 "FileDescription" "Stub"','VIAddVersionKey /LANG=1033 "LegalCopyright" "Stub"',
          'Section','SectionEnd') | Set-Content -LiteralPath "$root/stub.nsi" -Encoding utf8BOM
        & $Compiler /V2 "$root/stub.nsi"
        if($LASTEXITCODE) {throw 'Could not compile the stand-in'}
        @('SetOutPath "$Pending"',"File `"$root\$version\Selecta.exe`"","File `"$root\$version\LICENSE`"") |
            Set-Content -LiteralPath "$root/install.nsh" -Encoding utf8BOM
        'Delete "$INSTDIR\LICENSE"' | Set-Content -LiteralPath "$root/remove.nsh" -Encoding utf8BOM
        & $Compiler /V2 "/DREHEARSAL=$root" "/DREGKEY=$key" "/DRELEASE=$version" "/DAPP_ICON=$PWD\src-tauri\icons\mark.ico" "/DINSTALL_FILES=$root\install.nsh" "/DREMOVE_FILES=$root\remove.nsh" /DSIZE_KIB=1 "/DARTIFACT=$root\Setup-$version.exe" "Scripts/Windows/Selecta.nsi"
        if($LASTEXITCODE) {throw 'Could not compile isolated setup'}
    }
    Remove-Item -Path "HKCU:\$key" -Recurse -ErrorAction SilentlyContinue
}
# What two updates inside the app leave.
function Add-Updates([string]$Version='0.0.2') {
    foreach ($one in $hash) { New-Files "$program/Versions/$one" 'Selecta.exe','SHA256SUMS.txt','docs/manual.md' }
    New-Files "$program/Versions" 'active.json','previous.json'
    Set-ItemProperty -Path "HKCU:\$key" -Name DisplayVersion -Value $Version
}
function Add-Program([string]$Name) {
    New-Files "$programs/$Name" 'Selecta.exe','docs/manual.md'
    Set-Content -LiteralPath "$programs/$Name/Selecta.install" -Value 'Selecta 0.0.0'
}
function Get-Beside { @(Get-ChildItem -LiteralPath $programs -Force | ForEach-Object Name | Sort-Object) -join ' ' }
# As Windows starts it: a copy in the temporary folder does the work.
function Remove-Program {
    Invoke-Step "$program/Uninstall.exe" | Out-Null
    for ($i=0; $i -lt 200 -and (Test-There "$program/Uninstall.exe"); $i++) {Start-Sleep -Milliseconds 100}
    Start-Sleep -Milliseconds 500
}

try {
    New-Case 'fresh'
    New-Item -ItemType Directory -Path $programs | Out-Null
    Assert ((Invoke-Step "$root/Setup-0.0.1.exe") -eq 0) 'Fresh setup failed'
    Assert ((Get-Beside) -eq 'Selecta' -and (Test-There "$root/Selecta.lnk")) 'Unexpected fresh installation'
    Remove-Program
    Assert (!(Test-There $program) -and !(Test-There "$root/Selecta.lnk") -and !(Test-Path "HKCU:\$key")) 'Uninstall left the program'
    Assert (Test-There "$root/Selecta/Data/Keep.txt") 'Uninstall touched the library'
    'PASS Fresh setup and uninstall'

    New-Case 'updated'
    Assert ((Invoke-Step "$root/Setup-0.0.1.exe") -eq 0) 'Setup failed'
    Add-Updates '0.0.3'
    Assert ((Invoke-Step "$root/Setup-0.0.2.exe") -eq 3 -and (Test-There "$program/Versions/active.json")) 'Setup replaced a newer version'
    Add-Updates '0.0.2'
    Add-Program 'Selecta.before-0.0.1'
    Add-Program 'Selecta.before-0.0.2'
    Add-Program 'Selecta.next-0.0.1-77'
    Add-Program 'Selecta.before-data'
    New-Files "$programs/Selecta.before-data/Versions/$($hash[0])/Data" 'Library.db'
    Add-Program 'Selecta.before-junction'
    New-Files "$root/Elsewhere" 'Selecta.install','Music.txt'
    New-Item -ItemType Junction -Path "$programs/Selecta.before-junction/docs/link" -Target "$root/Elsewhere" | Out-Null
    New-Item -ItemType Junction -Path "$programs/Selecta.before-link" -Target "$root/Elsewhere" | Out-Null
    New-Files "$programs/Selecta.before-foreign" 'Notes.txt'
    New-Files "$programs/Selected" 'Selecta.install'
    $stay='Selecta Selecta.before-data Selecta.before-foreign Selecta.before-junction Selecta.before-link'
    # An open file holds the program folder. The switch fails, and nothing goes.
    $before=Get-Beside
    $held=[IO.File]::Open("$program/LICENSE",'Open','Read','Read')
    try {$rc=Invoke-Step "$root/Setup-0.0.2.exe"} finally {$held.Dispose()}
    Assert ($rc -eq 6 -and (Get-Beside) -eq $before) "A failed switch changed something ($rc)"
    Assert ((Get-Item "$program/Selecta.exe").VersionInfo.FileVersion -eq '0.0.1.0' -and (Test-There "$program/Versions/$($hash[1])/SHA256SUMS.txt")) 'The switch did not roll back'
    # One file is in use. The rest goes, and that folder goes the next time.
    $held=[IO.File]::Open("$programs/Selecta.before-0.0.1/docs/manual.md",'Open','Read','Read')
    try {$rc=Invoke-Step "$root/Setup-0.0.2.exe"} finally {$held.Dispose()}
    Assert ($rc -eq 0) "A held file failed setup ($rc)"
    Assert ((Get-Beside) -eq ($stay.Replace('Selecta.before-data','Selecta.before-0.0.1 Selecta.before-data') + ' Selected')) "Wrong folders left: $(Get-Beside)"
    Assert ((Test-There "$programs/Selecta.before-0.0.1/Selecta.install") -and !(Test-There "$programs/Selecta.before-0.0.1/Selecta.exe")) 'The held folder lost its marker'
    Assert (!(Test-There "$program/Versions") -and (Get-ItemProperty "HKCU:\$key").DisplayVersion -eq '0.0.2') 'Wrong version in place'
    'PASS Setup after updates inside the app, a failed switch and a held file'

    Add-Updates
    Remove-Program
    Assert (!(Test-Path "HKCU:\$key")) 'Uninstall left the registration'
    Assert ((Get-Beside) -eq "$($stay.Substring(8)) Selected") "Wrong folders after uninstall: $(Get-Beside)"
    foreach ($kept in "$programs/Selecta.before-data/Versions/$($hash[0])/Data/Library.db","$programs/Selecta.before-data/Selecta.exe",
        "$programs/Selecta.before-junction/Selecta.exe","$root/Elsewhere/Music.txt","$root/Elsewhere/Selecta.install",
        "$programs/Selecta.before-foreign/Notes.txt","$programs/Selected/Selecta.install","$root/Selecta/Data/Keep.txt") {
        Assert (Test-There $kept) "Lost $kept"
    }
    'PASS Uninstall after updates. Data, links and unknown folders stay'

    New-Case 'remains'
    New-Files "$program/Versions/$($hash[0])" 'Selecta.exe','SHA256SUMS.txt'
    New-Files "$program/Versions" 'active.json'
    New-Files $program 'Notes.txt'
    Assert ((Invoke-Step "$root/Setup-0.0.2.exe") -eq 3 -and (Test-There "$program/Versions/active.json")) 'Setup replaced an unknown folder'
    Remove-Item -LiteralPath "$program/Notes.txt"
    Assert ((Invoke-Step "$root/Setup-0.0.2.exe") -eq 0) 'Setup refused what an earlier uninstaller left'
    Assert ((Get-Beside) -eq 'Selecta' -and !(Test-There "$program/Versions") -and (Test-There "$root/Selecta.lnk")) 'Unexpected installation'
    New-Files "$program/Versions/$($hash[0])/Data" 'Library.db'
    Remove-Program
    Assert (!(Test-There "$program/Selecta.exe") -and (Test-There "$program/Versions/$($hash[0])/Data/Library.db")) 'Uninstall removed a library'
    'PASS Setup over what an earlier uninstaller left'
} finally {
    Remove-Item -Path "HKCU:\$key" -Recurse -ErrorAction SilentlyContinue
}
