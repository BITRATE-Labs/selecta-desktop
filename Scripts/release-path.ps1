# Keep the previous Practice library and its recordings when staging a new build.
$version = (Get-Content -Raw -LiteralPath "$PSScriptRoot/../package.json" | ConvertFrom-Json).version
if ($version -notmatch '\A[0-9]+\.[0-9]+\.[0-9]+\z') { throw 'Expected a three-part release version' }
"outputs/v$version"
