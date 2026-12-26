# Build and sign a release on this PC. On GitHub, build.yml runs the same Build
# and release.yml signs with the same script. Signing here takes the key from
# this account's protected copy. Notes default to docs/Versions.md.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Build','Sign')][string] $Action,
    [string] $Notes,
    [switch] $WithoutUsageReporting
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
        & "$PSScriptRoot/package.ps1" -WithoutUsageReporting:$WithoutUsageReporting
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
node Scripts/release-feed.mjs --prepare $rel "$rel/notice.json" @($Notes | Where-Object { $_ })
if ($LASTEXITCODE) {throw 'The build is not ready to sign'}
node Scripts/sign-notice.mjs $rel
if ($LASTEXITCODE) {throw 'The build was not signed'}
New-Item -ItemType Directory -Path "$rel/Feed" | Out-Null
Copy-Item -LiteralPath "$rel/Selecta-win-x64.zip","$rel/channel.json" -Destination "$rel/Feed"
