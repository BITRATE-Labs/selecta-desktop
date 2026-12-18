# Build and sign locally by default. Publish is a separate explicit invocation
# and may be retried with the same signed release.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Build','Sign','Publish','Status')][string] $Action,
    [string] $Notes
)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
if ($Action -eq 'Status') {
    node --use-system-ca Scripts/publish-update.mjs --status
    if ($LASTEXITCODE) {throw 'The update feed did not respond as expected.'}
    return
}
$config=node Scripts/channel-credentials.mjs inspect | ConvertFrom-Json
if ($LASTEXITCODE -or $config.feed -cne 'https://dj-updates.basicbit.net/stable/channel.json' -or $config.key -cnotmatch '^[0-9a-f]{64}$'){
    throw 'The Windows publisher identity does not match the stable channel.'
}
$rel=& "$PSScriptRoot/release-path.ps1"
$version=(Get-Content -LiteralPath package.json -Raw|ConvertFrom-Json).version
$oldFeed=$env:SELECTA_DESKTOP_UPDATE_FEED
$oldKey=$env:SELECTA_DESKTOP_UPDATE_KEY
$oldSigning=$env:SELECTA_DESKTOP_SIGNING_KEY_PATH
$oldBuild=$env:SELECTA_BUILD # Feature flags: stable builds are release builds (docs/Feature-flags.md)
try {
    $env:SELECTA_DESKTOP_UPDATE_FEED=$config.feed
    $env:SELECTA_DESKTOP_UPDATE_KEY=$config.key
    $env:SELECTA_DESKTOP_SIGNING_KEY_PATH=$config.path
    if ($Action -eq 'Build'){
        if(Test-Path -LiteralPath "$rel/Feed"){throw 'This version was signed already. Bump the version to build again.'}
        $env:SELECTA_BUILD='release' # Feature flags (docs/Feature-flags.md)
        & "$PSScriptRoot/package.ps1"
        if ($LASTEXITCODE) {throw 'Packaging failed'}
        & "$PSScriptRoot/installer.ps1"
        if ($LASTEXITCODE) {throw 'Installer creation failed'}
        return
    }
    $checked=& "$PSScriptRoot/verify-archive.ps1" | ConvertFrom-Json
    if ($checked.appVersion -ne $version){throw 'Verify the release version first'}
    if ($Action -eq 'Sign') {
        if (!$Notes) {throw 'Supply short release notes with -Notes'}
        node Scripts/release-feed.mjs --release $rel "$rel/Feed" $Notes
        if ($LASTEXITCODE) {throw 'The build was not signed'}
        return
    }
    $archive="Selecta-win-x64.zip"
    if((Get-FileHash -LiteralPath "$rel/Feed/$version/$archive").Hash -ne (Get-FileHash -LiteralPath "$rel/$archive").Hash){
        throw 'Signed and verified ZIPs differ'
    }
    node --use-system-ca Scripts/publish-update.mjs "$rel/Feed"
    if ($LASTEXITCODE) {throw 'Publication could not be confirmed. Check Status before retrying.'}
} finally {
    $env:SELECTA_DESKTOP_UPDATE_FEED=$oldFeed
    $env:SELECTA_DESKTOP_UPDATE_KEY=$oldKey
    $env:SELECTA_DESKTOP_SIGNING_KEY_PATH=$oldSigning
    $env:SELECTA_BUILD=$oldBuild # Feature flags
}
