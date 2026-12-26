# Download a build tool, check its SHA-256 and unpack it into a new folder.
param(
    [Parameter(Mandatory)][string] $Destination,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string] $Sha256,
    [Parameter(Mandatory)][ValidatePattern('^https://.+\.zip$')][string] $Url
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path $Destination | Out-Null
$zip = Join-Path $Destination 'download.zip'
curl.exe -fsSL --proto '=https' --retry 6 --output $zip $Url
if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $zip).Hash -ne $Sha256) { throw "Download failed validation for $Url" }
Expand-Archive -LiteralPath $zip -DestinationPath $Destination
Remove-Item -LiteralPath $zip
