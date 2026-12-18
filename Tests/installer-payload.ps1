# Check the actual installer without running its setup program.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Run,
    [string] $SevenZip = "$env:ProgramFiles\7-Zip\7z.exe"
)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$root = & ./Scripts/release-path.ps1
$portable = & ./Scripts/verify-archive.ps1 | ConvertFrom-Json
if ($LASTEXITCODE) {throw 'Portable verification failed'}
$file = "$root/Selecta-$($portable.appVersion)-x64-Setup.exe"
$setup = (Get-FileHash -LiteralPath $file).Hash
if ($setup -ne (Get-Content -LiteralPath "$file.sha256").Split(' ')[0]) {
    throw 'Installer checksum mismatch'
}
$app = "$root/Selecta"
$names = @('SHA256SUMS.txt') + @(Get-Content -LiteralPath "$app/SHA256SUMS.txt" |
    ForEach-Object { $_.Substring(66).Replace('/','\') })
$listing = @(& $SevenZip l -ba -slt $file | Where-Object { $_.StartsWith('Path = ') } |
    ForEach-Object { $_.Substring(7) })
if ($LASTEXITCODE) {throw 'Could not read the installer inventory'}
$prefix = @($listing | ForEach-Object {
    if ($_ -match '^(\$_[0-9]+_\\)SHA256SUMS\.txt$') { $Matches[1] }
})
if ($prefix.Count -ne 1) {throw 'Expected one application payload'}
$program = @($names | ForEach-Object { $prefix[0] + $_ })
$resources = @('$PLUGINSDIR\modern-wizard.bmp','$PLUGINSDIR\nsDialogs.dll','$PLUGINSDIR\System.dll')
if (Compare-Object -CaseSensitive ($program + $resources) $listing) {
    throw 'Unexpected file names in the Windows setup'
}
$trial = (New-Item -ItemType Directory -Path "work/$Run").FullName
& $SevenZip x -bd -bb0 "-o$trial" $file | Out-Null
if ($LASTEXITCODE) {throw 'Could not extract installer'}
$payload = Join-Path $trial $prefix[0]
foreach ($name in $names) {
    $fromZip = (Get-FileHash -LiteralPath "$app/$name").Hash
    $fromSetup = (Get-FileHash -LiteralPath "$payload/$name").Hash
    if ($fromZip -ne $fromSetup) {throw "Installer bytes differ in $name"}
}
if ($names.Count -ne $portable.matchedEntries) {throw 'Wrong number of matched files'}
$receipt = [ordered]@{
    version = $portable.appVersion
    installer = $setup.ToLowerInvariant()
    archive = $portable.sha256.ToLowerInvariant()
    app = (Get-FileHash -LiteralPath "$payload/Selecta.exe").Hash.ToLowerInvariant()
    matched = $names.Count
    installerResources = $resources.Count
    method = 'Extract the release installer with 7-Zip and hash each program file against the verified ZIP.'
}
$receipt | ConvertTo-Json | Set-Content -LiteralPath "$trial/receipt.json" -Encoding utf8
$receipt | ConvertTo-Json
