#Requires -Version 7.2

<#
.SYNOPSIS
Check a downloaded selecta-release.zip and stage offline update tests.
.DESCRIPTION
Use the matching release checkout as SourceRoot. Supply a new destination
under an existing scratch folder. ArtifactSha256 accepts the digest from
CI with or without the sha256: prefix. PriorLab is an optional older
disposable Selecta directory with the generated Crate. Only the lab copy
gets audio. The approval check uses Node 24.

This checks package consistency. Verify the origin of all four CI files
separately before running the apps. Nothing here launches, signs or publishes
the downloaded files. The installer has no digest in the unsigned notice.
.EXAMPLE
./Scripts/stage-candidate.ps1 -Artifact work/download/selecta-release.zip -Destination work/candidate -PriorLab work/older/Selecta

After verifying origin, run both tests from the matching release checkout.
python -B Tests/updates.py work/test-update work/candidate/Selecta work/candidate
python -B Tests/profile-upgrade.py work/test-profile work/older/Selecta work/candidate/lab/Selecta
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Artifact,
    [Parameter(Mandatory)][string] $Destination,
    [string] $PriorLab,
    [string] $SourceRoot = "$PSScriptRoot/..",
    [ValidatePattern('\A(?:sha256:)?[a-fA-F0-9]{64}\z')][string] $ArtifactSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Only extract the exact names from the trusted inventory, once each.
function Expand-CandidateZip([string] $Path, [string] $Folder, [string[]] $Names) {
    $expected = [Collections.Generic.HashSet[string]]::new($Names, [StringComparer]::Ordinal)
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $total = 0L
        foreach ($entry in $zip.Entries) {
            $type = ($entry.ExternalAttributes -shr 16) -band 0xf000
            if (!$expected.Remove($entry.FullName) -or $type -notin 0,0x8000 -or
                ($entry.ExternalAttributes -band 0x400)) { throw 'Unexpected or duplicate ZIP entry' }
            $total += $entry.Length
            if ($entry.Length -gt 512MB -or $total -gt 1GB -or
                ($entry.FullName -in 'notice.json','build-notes.json','Selecta/SHA256SUMS.txt' -and $entry.Length -gt 1MB)) {
                throw 'Oversized ZIP entry'
            }
        }
        if ($expected.Count) { throw 'Incomplete ZIP inventory' }
        foreach ($entry in $zip.Entries) {
            $file = [IO.Path]::GetFullPath($entry.FullName, $Folder)
            if (!$file.StartsWith($Folder + [IO.Path]::DirectorySeparatorChar, [StringComparison]::Ordinal)) {
                throw 'Invalid ZIP path'
            }
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $file, $false)
        }
    } finally { $zip.Dispose() }
}

function Get-CandidateHash([string] $Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

# Reuse the release check for the actual notes, pictures and archive.
# The helper comes from this checkout. The downloaded package is data only.
function Test-CandidateNotes([string] $Folder, [string] $Hash) {
    @'
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const [helper, source, version, folder, hash] = process.argv.slice(2);
const { approvalReview, verifyBuild } = await import(pathToFileURL(helper));
try {
    const review = verifyBuild(folder, hash, approvalReview(version, source));
    const notice = JSON.parse(readFileSync(folder + "/notice.json"));
    if (notice.notes !== review.line) process.exitCode = 1;
} catch {
    process.exitCode = 1;
}
'@ | node --input-type=module - "$PSScriptRoot/notes.mjs" $SourceRoot $version $Folder $Hash
    if ($LASTEXITCODE) { throw 'Candidate does not match the approved release' }
}

function Copy-LabCrate([string] $Prior, [string] $Target) {
    $crate = Get-Item -LiteralPath "$Prior/Crate"
    if ($crate.LinkType -or !$crate.PSIsContainer) {
        throw 'Use a separate generated lab crate without a profile'
    }
    [void][IO.Directory]::CreateDirectory($Target)
    foreach ($name in 'crate.json','studies.json') {
        $manifest = Get-Item -LiteralPath "$crate/$name"
        if ($manifest.LinkType -or $manifest.Length -gt 1MB) { throw 'Invalid lab manifest' }
        [IO.File]::Copy($manifest.FullName, "$Target/$name")
        $rows = Get-Content -Raw -LiteralPath "$Target/$name" | ConvertFrom-Json -NoEnumerate
        if ($rows -isnot [array] -or !$rows.Count -or $rows.Count -gt 100) { throw 'Invalid lab manifest size' }
        $extension = if ($name -eq 'crate.json') { 'wav' } else { 'ogg' }
        foreach ($row in $rows) {
            if ($row.path -isnot [string] -or $row.path -cnotmatch "\ASelecta Lab - [A-Za-z0-9 -]+\.$extension\z") {
                throw 'Expected only generated lab tracks'
            }
            $track = Get-Item -LiteralPath "$crate/$($row.path)"
            if ($track.LinkType -or $track.Length -gt 64MB) { throw 'Invalid lab track' }
            $out = "$Target/$($row.path)"
            [IO.File]::Copy($track.FullName, $out)
            if ((Get-CandidateHash $out) -cne $row.id) { throw 'Lab track checksum mismatch' }
        }
    }
}

$artifactFile = Get-Item -LiteralPath $Artifact
$dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $dest) { throw 'Choose a new destination' }
$parent = Get-Item -LiteralPath ([IO.Path]::GetDirectoryName($dest))
for ($dir = $parent; $dir; $dir = $dir.Parent) {
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Choose a destination without linked directories' }
}
$config = Get-Content -LiteralPath "$SourceRoot/src-tauri/tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version
if ($version -cnotmatch '\A\d+\.\d+\.\d+\z') { throw 'Unexpected source version' }
if ($PriorLab) {
    $prior = Get-Item -LiteralPath $PriorLab
    if ($prior.LinkType -or (Test-Path -LiteralPath "$prior/Data") -or
        $dest.StartsWith($prior.FullName + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Keep the destination separate from the disposable prior lab'
    }
    $old = (Get-Item -LiteralPath "$prior/Selecta.exe").VersionInfo.ProductVersion
    if (!$old -or [version]$old -ge [version]$version) { throw 'Expected an older lab app' }
}
if ($ArtifactSha256 -and (Get-CandidateHash $artifactFile.FullName) -ne ($ArtifactSha256 -replace '^sha256:','')) {
    throw 'Downloaded artifact checksum mismatch'
}
$portable = 'Selecta-win-x64.zip'
$installer = "Selecta-$version-x64-Setup.exe"
$files = [string[]]@(& "$PSScriptRoot/Verify.ps1" -Inventory -Release)
$stage = (New-Item -ItemType Directory -Path (Join-Path $parent ".candidate-$([guid]::NewGuid())")).FullName
try {
    Expand-CandidateZip $artifactFile.FullName $stage @($portable,$installer,'notice.json','build-notes.json')
    $notice = Get-Content -LiteralPath "$stage/notice.json" -Raw | ConvertFrom-Json
    $hash = Get-CandidateHash "$stage/$portable"
    Test-CandidateNotes $stage $hash
    if ($hash -cne $notice.archive -or $notice.bytes -isnot [long] -or
        (Get-Item -LiteralPath "$stage/$portable").Length -ne $notice.bytes -or $config.identifier -cne $notice.product -or
        'windows-x86_64' -cne $notice.target -or $version -cne $notice.release.app) {
        throw 'Release metadata, reviewed notes or portable archive mismatch'
    }
    Expand-CandidateZip "$stage/$portable" $stage (@('SHA256SUMS.txt') + $files | ForEach-Object { "Selecta/$_" })
    $app = "$stage/Selecta"
    $index = "$app/SHA256SUMS.txt"
    if ((Get-CandidateHash $index) -cne $notice.index) { throw 'Portable manifest checksum mismatch' }
    $pending = [Collections.Generic.HashSet[string]]::new($files, [StringComparer]::Ordinal)
    foreach ($row in Get-Content -LiteralPath $index) {
        if ($row -cnotmatch '^([A-F0-9]{64})  (.+)$' -or !$pending.Remove($Matches[2])) { throw 'Invalid manifest row' }
        if ((Get-CandidateHash "$app/$($Matches[2])") -ne $Matches[1]) { throw 'Package member checksum mismatch' }
    }
    if ($pending.Count) { throw 'Incomplete portable manifest' }
    foreach ($binary in "$app/Selecta.exe","$stage/$installer") {
        if ((Get-Item -LiteralPath $binary).VersionInfo.ProductVersion -cne $version) { throw 'Binary version mismatch' }
    }
    [IO.File]::WriteAllText("$stage/Selecta-win-x64.sha256", "$hash  $portable" + [Environment]::NewLine)
    if ($PriorLab) {
        $lab = "$stage/lab/Selecta"
        [IO.Directory]::CreateDirectory("$stage/lab") | Out-Null
        Copy-Item -LiteralPath $app -Destination $lab -Recurse
        Copy-LabCrate $prior.FullName "$lab/Crate"
    }
    [IO.Directory]::Move($stage, $dest)
} catch {
    # This unique sibling was created by this invocation. Never clean the destination.
    Remove-Item -LiteralPath $stage -Recurse -Force
    throw
}
"Checked Selecta $version and $($files.Count) file hashes. Verify origin before running the staged apps."
"Updater app in $(Join-Path $dest 'Selecta')"
if ($PriorLab) { "Upgrade lab in $(Join-Path $dest 'lab/Selecta')" }
