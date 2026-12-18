# Validate all ZIP members independently of an existing desktop profile.
# Only release artifacts are read. This script never extracts the archive.
param([ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Trial)
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
$ErrorActionPreference = 'Stop'
$root = if ($Trial) { (Resolve-Path "work/$Trial").Path } else { (Resolve-Path $buildRoot).Path }
$dir = Join-Path $root 'Selecta'
$version=(Get-Item -LiteralPath "$dir/Selecta.exe").VersionInfo.ProductVersion
$clean = [version]$version -ge [version]'0.6.3'
$releaseKind = !(Test-Path -LiteralPath "$dir/docs/DDJ-FLX10.md") # Feature flags: 0.7.0 release packages left out the FLX guide
$required = if ($clean) { 1 + @(& "$PSScriptRoot/Verify.ps1" -Inventory -Release:$releaseKind).Count } elseif ($version -eq '0.5.0') { 52 } elseif (Test-Path -LiteralPath "$dir/StemEngine/SelectaParts.exe") { 64 } else { 58 }
$archive=Join-Path $root 'Selecta-win-x64.zip'
$ziphash=(Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash
if($ziphash -ne (Get-Content -LiteralPath "$root/Selecta-win-x64.sha256").Split(' ')[0]) {throw 'ZIP checksum'}
& "$dir/Verify.ps1" | Out-Host
$files=@{'Selecta/SHA256SUMS.txt'=(Get-FileHash -LiteralPath "$dir/SHA256SUMS.txt").Hash}
foreach ($row in (Get-Content "$dir/SHA256SUMS.txt")) {
    $name='Selecta/'+$row.Substring(66)
    if ($clean -and $name -match '/(Crate|Example)/|\.(wav|ogg|mp3|flac|aiff?|m4a|opus|webm)$') {throw "Unexpected audio in package"}
    if($files.ContainsKey($name)){throw "Duplicate $name"}
    $files[$name]=$row.Substring(0,64)
}
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
$hash=[Security.Cryptography.SHA256]::Create()
$uncompressed=0
try {
    $count = $zip.Entries.Count
    if($count -ne $required -or $files.Count -ne $count){throw 'Unexpected inventory'}
    foreach($entry in $zip.Entries) {
        if(!$files.ContainsKey($entry.FullName) -or $entry.FullName -match '(^|/)(\.\.|Data|WebView|work|\.isolated|target)(/|$)'){ throw "Unexpected path $($entry.FullName)" }
        $reader=$entry.Open()
        try {
            $got=([BitConverter]::ToString($hash.ComputeHash($reader))).Replace('-','')
            if($got -ne $files[$entry.FullName]) {throw "Archive member mismatch for $($entry.FullName)"}
            [void]$files.Remove($entry.FullName)
            $uncompressed+=$entry.Length
        } finally { $reader.Dispose() }
    }
    if($files.Count) {throw 'Missing package content'}
} finally { $hash.Dispose(); $zip.Dispose() }
[ordered]@{sha256=$ziphash; zipBytes=(Get-Item $archive).Length; unpackedBytes=$uncompressed; matchedEntries=$count; manifest=($count-1); appVersion=$version; extraProfiles=0} | ConvertTo-Json
