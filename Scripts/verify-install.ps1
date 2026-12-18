# Inspect the user's installation without launching it, or exercise a disposable installer.
param([ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Rehearsal,
      [ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Trial,
      [switch]$Keep, [switch]$ExerciseLocks)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
$rel = if ($Trial) {(Resolve-Path "work/$Trial").Path} else {(Resolve-Path $buildRoot).Path}
$version = (Get-Item -LiteralPath "$rel/Selecta/Selecta.exe").VersionInfo.ProductVersion
if ($version -notmatch '^\d+\.\d+\.\d+$') {throw 'Missing app version in reference package'}
if ($ExerciseLocks -and !$Rehearsal) { throw 'Folder lock tests require an isolated rehearsal' }
if ($Rehearsal) {
    $root=(Resolve-Path "work/$Rehearsal").Path
    if ((Split-Path -Parent $root) -ne (Resolve-Path work).Path) {throw 'Rehearse only in the local project'}
    $link = "$root/Selecta.lnk"
    $setup = "$root/DryRunSetup.exe"
    $program = "$root/Programs/Selecta"
    if ((Test-Path $program) -or (Test-Path $link)) {throw 'Use a fresh setup rehearsal folder'}
    $seed = "$root/DryRunSeed.exe"
    if (Test-Path -LiteralPath $seed) {
        $rc = (Start-Process -FilePath $seed -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
        if ($rc -ne 0) {throw "Seed setup failed ($rc)"}
        & "$program/Verify.ps1"
        $before = (Get-FileHash -LiteralPath "$program/Selecta.exe").Hash
        $prior = (Get-Item -LiteralPath "$program/Selecta.exe").VersionInfo.ProductVersion
        if ([version]$version -le [version]$prior) {throw 'Expected a newer test build'}
        $personal = New-Item -ItemType Directory -Path "$root/Selecta/Data"
        Set-Content -LiteralPath "$personal/Keep.txt" -Value 'Independent library' -NoNewline
        Set-Content -LiteralPath "$program/Old.txt" -Value 'Unrelated file' -NoNewline
        $busy = [IO.File]::Open("$program/Selecta.exe",'Open','Read','Read')
        try {
            $rc = (Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
            if ($rc -ne 5) {throw "Expected a busy-file refusal ($rc)"}
        } finally { $busy.Dispose() }
        if ((Get-FileHash -LiteralPath "$program/Selecta.exe").Hash -ne $before -or (Test-Path "$program.next-$version")) {throw 'Locked app was changed'}
    }
    if ($ExerciseLocks) {
        if (!(Test-Path -LiteralPath $seed)) {throw 'Folder lock tests need an older seed installation'}
        & "$PSScriptRoot/../Tests/installer-locks.ps1" -Rehearsal $Rehearsal -Version $version -Before $before
    } else {
        $rc = (Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
        if ($rc -ne 0) {throw "Local rehearsal install failed ($rc)"}
    }
    if (Test-Path -LiteralPath $seed) {
        $backup = "$program.before-$version"
        if ((Get-FileHash -LiteralPath "$backup/Selecta.exe").Hash -ne $before -or (Get-Content -LiteralPath "$backup/Old.txt" -Raw) -ne 'Unrelated file') {throw 'Missing previous files'}
        if ((Get-Content -LiteralPath "$personal/Keep.txt" -Raw) -ne 'Independent library' -or (Test-Path -LiteralPath "$program/Data")) {throw 'Profile isolation failed'}
        & "$backup/Verify.ps1"
        foreach ($other in $setup,$seed) {
            $rc = (Start-Process -FilePath $other -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
            if ($rc -ne 3) {throw "Expected a duplicate or downgrade refusal ($rc)"}
        }
        "Rehearsed $prior to $version, busy file, preserved previous files, duplicate setup and downgrade refusal."
    }
} else {
    $program = "$env:LOCALAPPDATA/Programs/Selecta"
    $link = [IO.Path]::Combine([Environment]::GetFolderPath('Programs'),'Selecta.lnk')
    $props=Get-ItemProperty -LiteralPath HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/Selecta
    if ($props.DisplayName -ne 'Selecta' -or $props.DisplayVersion -ne $version -or $props.InstallLocation -ne [IO.Path]::GetFullPath($program)) {throw 'Unexpected application registration'}
}
if (!(Test-Path -LiteralPath $link)) {throw 'Missing shortcut'}
$shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
$exe=[IO.Path]::GetFullPath("$program/Selecta.exe")
if ($shortcut.TargetPath -ne $exe -or $shortcut.Arguments -ne '' -or $shortcut.WorkingDirectory -ne [IO.Path]::GetFullPath($program)) {throw 'Unexpected shortcut properties'}
if ((Get-Content -LiteralPath "$program/Selecta.install" -First 1) -ne "Selecta $version") {throw 'Unexpected program version'}
if ((Get-FileHash -LiteralPath "$program/SHA256SUMS.txt").Hash -ne (Get-FileHash -LiteralPath "$rel/Selecta/SHA256SUMS.txt").Hash) {throw 'Unexpected installation inventory'}
& "$program/Verify.ps1"
"Shortcut verified to $exe"
"SHA256 " + (Get-FileHash -LiteralPath $exe).Hash
if ($Rehearsal -and !$Keep) {
    $sentinel = "$program/Keep.txt"
    Set-Content -LiteralPath $sentinel -Value 'Unrelated data' -NoNewline
    $rc=(Start-Process -FilePath "$program/Uninstall.exe" -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait).ExitCode
    if ($rc -ne 0) {throw "Rehearsal uninstaller failed ($rc)"}
    $left=Get-ChildItem -LiteralPath $program -Force
    if ((Test-Path -LiteralPath $link) -or $left.Count -ne 1 -or (Get-Content -LiteralPath $sentinel -Raw) -ne 'Unrelated data') {throw 'Unexpected files after rehearsal uninstall'}
    "Removed just the rehearsed installation. Unrelated file kept."
}
