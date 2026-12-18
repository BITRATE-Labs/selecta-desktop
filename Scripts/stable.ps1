# Build and sign a release. .github/workflows/release.yml runs the same two
# steps and attaches the results to a draft GitHub Release. Signing takes the
# key from SELECTA_UPDATE_SIGNING_KEY or this account's protected copy.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Build','Sign')][string] $Action,
    [string] $Notes
)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
$rel=& "$PSScriptRoot/release-path.ps1"
$version=(Get-Content -LiteralPath package.json -Raw|ConvertFrom-Json).version
if ($Action -eq 'Build'){
    if(Test-Path -LiteralPath "$rel/Feed"){throw 'This version was signed already. Bump the version to build again.'}
    $oldBuild=$env:SELECTA_BUILD # Feature flags: stable builds are release builds (docs/Feature-flags.md)
    try {
        $env:SELECTA_BUILD='release' # Feature flags (docs/Feature-flags.md)
        & "$PSScriptRoot/package.ps1"
        if ($LASTEXITCODE) {throw 'Packaging failed'}
        & "$PSScriptRoot/installer.ps1"
        if ($LASTEXITCODE) {throw 'Installer creation failed'}
    } finally {
        $env:SELECTA_BUILD=$oldBuild # Feature flags
    }
    return
}
$checked=& "$PSScriptRoot/verify-archive.ps1" | ConvertFrom-Json
if ($checked.appVersion -ne $version){throw 'Verify the release version first'}
if (!$Notes) {throw 'Supply short release notes with -Notes'}
node Scripts/release-feed.mjs --release $rel "$rel/Feed" $Notes
if ($LASTEXITCODE) {throw 'The build was not signed'}
node Scripts/check-feed.mjs "$rel/Feed"
if ($LASTEXITCODE) {throw 'The signed feed does not verify'}
