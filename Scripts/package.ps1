param(
    [switch] $Prepared,
    [switch] $UnpackedOnly,
    [switch] $WithoutUsageReporting,
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Trial
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if ($Trial -and !$Prepared) {throw 'An isolated trial requires prepared executables'}
$release = if ($Trial) { Join-Path $PWD "work/$Trial" } else { Join-Path $PWD $buildRoot }
$out = Join-Path $release 'Selecta'
if (Test-Path -LiteralPath "$out/Data") { throw 'Choose a clean staging directory. Existing user data must be kept separate.' }
New-Item -ItemType Directory -Path $out -Force | Out-Null
New-Item -ItemType Directory -Path 'work' -Force | Out-Null
if (!$Prepared) {
    # Vite and Cargo both read these two from the environment.
    if ($env:SELECTA_BUILD -eq 'release') { & "$PSScriptRoot/usage-values.ps1" -Optional:$WithoutUsageReporting }
    # 0.8.7 went out with Discord activity switched off because this was empty.
    if ($env:SELECTA_BUILD -eq 'release' -and $env:SELECTA_DISCORD_APPLICATION_ID -notmatch '^[1-9]\d{16,19}$') { throw 'This release would have no Discord activity. Set SELECTA_DISCORD_APPLICATION_ID (docs/BUILD.md).' }
    $targets = @()
    $runtimes = $null
    $flags = $env:CARGO_ENCODED_RUSTFLAGS
    try {
        if ($env:GITHUB_ACTIONS -eq 'true') {
            # Keep workspace features, but link only the programs we ship.
            $targets = '--bin','selecta-desktop','--bin','selecta-tool','--bin','selecta-clock','--bin','selecta-parts'
            # Both scripts write under work/. Only packaging needs their output.
            $runtimes = Start-Job -WorkingDirectory $PWD {
                $ErrorActionPreference = 'Stop'
                $timer = [Diagnostics.Stopwatch]::StartNew()
                ./Scripts/build-reader.ps1 -Restore 2>&1
                ./Scripts/stem-runtime.ps1 -Fetch 2>&1
                "Prepared the reader and stem runtime in $($timer.Elapsed.TotalSeconds.ToString('F1'))s"
            }
        }
        npm run build
        if ($LASTEXITCODE -ne 0) {throw 'React build failed'}
        # Rust writes source paths into programs, dependencies' too. Leave out the
        # folders of whoever builds. The last prefix that fits counts.
        $env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$HOME=~", "--remap-path-prefix=$PWD=selecta" -join [char]0x1f
        cargo build --locked --release --offline --workspace @targets
        if ($LASTEXITCODE -ne 0) {throw 'Windows build failed'}
        if ($runtimes) {
            $wait = [Diagnostics.Stopwatch]::StartNew()
            Receive-Job -Job $runtimes -Wait -ErrorAction Stop
            if ($runtimes.State -ne 'Completed') { throw 'Runtime setup was interrupted' }
            "Waited $($wait.Elapsed.TotalSeconds.ToString('F1'))s for runtimes after compilation"
        }
    } finally {
        $env:CARGO_ENCODED_RUSTFLAGS = $flags
        if ($runtimes) { Remove-Job -Job $runtimes -Force }
    }
    Copy-Item -LiteralPath target/release/selecta-desktop.exe -Destination "$out/Selecta.exe"
    Copy-Item -LiteralPath target/release/selecta-tool.exe -Destination "$out/SelectaTool.exe"
    Copy-Item -LiteralPath target/release/selecta-clock.exe -Destination "$out/SelectaClock.exe"
}
if ((Test-Path -LiteralPath "$out/Crate") -or (Test-Path -LiteralPath "$out/Example")) {
    throw 'Build into a clean directory. Keep audio fixtures in a separate test profile.'
}
& "$PSScriptRoot/openvr-runtime.ps1"
$runtime = Join-Path $PSScriptRoot '../src-tauri/vendor/openvr-2.18.4'
if ((Get-FileHash -LiteralPath "$runtime/openvr_api.dll").Hash -ne '5D2AB20DB40A68D5042AE52B1CAAEABE55E9DF09FFE9445AE07E1A3969EF7135' -or
    (Get-FileHash -LiteralPath "$runtime/LICENSE").Hash -ne 'F56FF606104D4EF18E617921A75C73AD73B5A1A1D70C69590C29DE16919E04AD') { throw 'Unexpected Valve OpenVR runtime or license' }
New-Item -ItemType Directory -Path "$out/OpenVR" -Force | Out-Null
Copy-Item -LiteralPath "$runtime/openvr_api.dll","$runtime/LICENSE" -Destination "$out/OpenVR"
$stemFiles = @(& "$PSScriptRoot/stem-runtime.ps1" -Destination $out)
$reader = Join-Path $PWD 'work/reader-dist'
$readerExe = Join-Path $reader 'LibraryReader.exe'
$readerLicenses = Join-Path $reader 'Reader licenses.txt'
$sources = @(Get-ChildItem -LiteralPath Scripts/Rekordbox -File) + @(Get-Item -LiteralPath Scripts/build-reader.ps1)
$latestSource = ($sources | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
if (!(Test-Path -LiteralPath $readerExe) -or !(Test-Path -LiteralPath $readerLicenses) -or
    (Get-Item -LiteralPath $readerExe).LastWriteTimeUtc -lt $latestSource -or
    (Get-Item -LiteralPath $readerLicenses).LastWriteTimeUtc -lt $latestSource) {
    ./Scripts/build-reader.ps1
    if ($LASTEXITCODE) {throw 'Build the local library reader before packaging'}
}
Copy-Item -LiteralPath $readerExe -Destination $out
cargo metadata --offline --locked --format-version 1 --filter-platform x86_64-pc-windows-msvc >work/metadata.json
if ($LASTEXITCODE -ne 0) {throw 'Metadata failed'}
if ($Trial) {node Scripts/notices.mjs $Trial} else {node Scripts/notices.mjs}
if ($LASTEXITCODE -ne 0) {throw 'Third-party notices failed'}
Copy-Item -LiteralPath $readerLicenses -Destination "$out/Notices"
$releaseKind = $env:SELECTA_BUILD -eq 'release' # Feature flags (docs/Feature-flags.md)
$files = @(& "$PSScriptRoot/Verify.ps1" -Inventory -Release:$releaseKind)
if (Compare-Object -CaseSensitive @($files -clike 'StemEngine/*') $stemFiles) { throw 'Unexpected stem runtime inventory' }
New-Item -ItemType Directory -Force -Path "$out/docs" | Out-Null
# Existing updaters accept fixed guide filenames. Include new controller
# instructions in the MIDI guide so old installations can take the update.
# Release builds leave out every passage between <!-- testing --> and <!-- /testing -->.
foreach ($name in ($files -clike "docs/*")) {
    $guide = Get-Content -LiteralPath $name -Raw -Encoding utf8
    if ($releaseKind) {
        $guide = $guide -replace '(?s)<!-- testing -->.*?<!-- /testing -->', ''
        if ($guide -match '<!-- /?testing -->') { throw "$name still contains a testing passage" }
    }
    if ($name -eq 'docs/MIDI Learn.md') {
        $guide = $guide.TrimEnd() + "`n`n" + (Get-Content -LiteralPath 'docs/Controllers.md' -Raw -Encoding utf8)
    }
    $guide = $guide.Replace('](Controllers.md)', '](MIDI%20Learn.md#controller-profiles)')
    [IO.File]::WriteAllText((Join-Path $out $name), $guide, [Text.UTF8Encoding]::new($false))
}
Copy-Item -LiteralPath 'LICENSE','Scripts/Verify.ps1' -Destination $out
# Never package a test profile, a library, or a recording.
$lines = foreach ($name in $files) {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $out $name)).Hash
    "$hash  $name"
}
$lines | Set-Content "$out/SHA256SUMS.txt" -Encoding ascii
& "$out/Verify.ps1"
if (!$UnpackedOnly) {
    $files += 'SHA256SUMS.txt'
    $archive = Join-Path $release 'Selecta-win-x64.zip'
    $temp = Join-Path $PWD "work/Selecta-$([guid]::NewGuid()).zip"
    $z = [IO.Compression.ZipFile]::Open($temp,'Create')
    try {
        foreach ($name in $files) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,(Join-Path $out $name),"Selecta/$name",'Fastest') | Out-Null
        }
    } finally { $z.Dispose() }
    # The completed scratch archive stays on the same volume.
    [IO.File]::Move($temp, $archive, $true)
    $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash
    "$sha  Selecta-win-x64.zip" | Set-Content "$release/Selecta-win-x64.sha256" -Encoding ascii
    "Portable archive $archive $sha"
}
