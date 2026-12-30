#Requires -Version 7.2
<#
.SYNOPSIS
Open Selecta as a first-time user. Each launch gets a new folder.
.EXAMPLE
./Scripts/first-run.ps1 Desktop -Executable ./target/release/selecta-desktop.exe
.EXAMPLE
./Scripts/first-run.ps1 Website
.EXAMPLE
./Scripts/first-run.ps1 WebApp -Site http://localhost:5173
#>
[CmdletBinding()]
param(
    [Parameter(Position=0)]
    [ValidateSet('Desktop','Website','WebApp')]
    [string] $Surface = 'Desktop',
    [string] $Executable = (Join-Path $PSScriptRoot '../target/release/selecta-desktop.exe'),
    [uri] $Site = 'https://selecta.basicbit.net/',
    [switch] $PrepareOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows) { throw 'This launcher needs Windows.' }

$local = [Environment]::GetFolderPath('LocalApplicationData')
if ($Surface -eq 'Desktop') {
    if ($env:WEBVIEW2_USER_DATA_FOLDER) { throw 'Remove the WebView2 profile override first.' }
    $program = (Get-Item -LiteralPath $Executable).FullName
    if ([IO.Path]::GetExtension($program) -ne '.exe') { throw 'Choose a Selecta executable.' }
} else {
    if (!$Site.IsAbsoluteUri -or $Site.UserInfo -or $Site.Query -or $Site.Fragment -or
        $Site.AbsolutePath -ne '/' -or
        ($Site.AbsoluteUri -ne 'https://selecta.basicbit.net/' -and
        !($Site.IsLoopback -and $Site.Scheme -in 'http','https'))) {
        throw 'Use the Selecta website or the root of a local test server.'
    }
    $program = @([Environment]::GetFolderPath('ProgramFilesX86'),$env:ProgramFiles,$local) |
        Where-Object { $_ } |
        ForEach-Object { Join-Path $_ 'Microsoft/Edge/Application/msedge.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$program) { throw 'Install Microsoft Edge to test the website.' }
}
$parent = Join-Path $local 'Selecta QA'
$name = '{0}-{1}-{2}' -f $Surface,(Get-Date -Format 'yyyyMMdd-HHmmss'),[guid]::NewGuid().ToString('N').Substring(0,10)
$run = (New-Item -ItemType Directory -Path (Join-Path $parent $name)).FullName
if ($Surface -eq 'Desktop') {
    # The app claims this new directory before it initializes the log.
    $profile = Join-Path $run 'Data'
    $arguments = @('--lab',$profile,'candidate')
} else {
    $profile = Join-Path $run 'Browser'
    $default = New-Item -ItemType Directory -Path (Join-Path $profile 'Default')
    [IO.File]::WriteAllText((Join-Path $default.FullName 'Preferences'), '{"signin":{"allowed":false}}')
    $url = if ($Surface -eq 'WebApp') { [uri]::new($Site,'app') } else { $Site }
    $arguments = @("--user-data-dir=$profile",'--no-first-run','--no-default-browser-check',
        '--disable-sync','--disable-extensions','--new-window',$url.AbsoluteUri)
}
if ($PrepareOnly) {
    return [pscustomobject]@{ Program=$program; Arguments=$arguments; Profile=$profile }
}
$start = [Diagnostics.ProcessStartInfo]::new($program)
$start.WorkingDirectory = Split-Path -Parent $program
foreach ($argument in $arguments) { $start.ArgumentList.Add($argument) }
$process = [Diagnostics.Process]::Start($start)
Write-Output "Started $Surface (PID $($process.Id)). Test data is in $profile"
if ($Surface -eq 'Desktop') {
    $failure = Join-Path $profile 'launch-error.txt'
    if ($process.WaitForExit(3000)) {
        if (Test-Path -LiteralPath $failure) { throw (Get-Content -LiteralPath $failure -Raw) }
        if ($process.ExitCode -or !(Test-Path -LiteralPath (Join-Path $profile '.candidate'))) {
            throw 'This build did not start a candidate session. Check the version and its log.'
        }
    }
}
