param(
    [switch] $Prepared,
    [string] $Example = '',
    [switch] $UnpackedOnly,
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Trial
)
. "$PSScriptRoot/../init.ps1"
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if ($Trial -and (!$Prepared -or !$Example)) {throw 'An isolated trial requires prepared executables, a crate and a verified example'}
$release = if ($Trial) { Join-Path $PWD "work/$Trial" } else { Join-Path $PWD $buildRoot }
$out = Join-Path $release 'Selecta'
if (Test-Path -LiteralPath "$out/Data") { throw 'Choose a clean staging directory. Existing user data must be kept separate.' }
New-Item -ItemType Directory -Path $out -Force | Out-Null
New-Item -ItemType Directory -Path 'work' -Force | Out-Null
if (!$Prepared) {
    npm run build
    if ($LASTEXITCODE -ne 0) {throw 'React build failed'}
    cargo build --locked --release --offline --workspace
    if ($LASTEXITCODE -ne 0) {throw 'Windows build failed'}
    Copy-Item -LiteralPath target/release/selecta-desktop.exe -Destination "$out/Selecta.exe"
    Copy-Item -LiteralPath target/release/selecta-tool.exe -Destination "$out/SelectaTool.exe"
    Copy-Item -LiteralPath target/release/selecta-clock.exe -Destination "$out/SelectaClock.exe"
    if (!(Test-Path "$out/Crate/crate.json")) {
        & target/release/crate-maker.exe "$out/Crate"
        if ($LASTEXITCODE -ne 0) {throw 'Demo generation failed'}
    }
}
if (Test-Path -LiteralPath "$out/Crate/studies.json") {
    & target/release/study-maker.exe "$out/Crate" --verify
} else {
    & target/release/study-maker.exe "$out/Crate"
}
if ($LASTEXITCODE -ne 0) {throw 'Practice music did not pass decoding checks'}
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
if (!$Example) {
    $exampleRun = "example-$(Get-Date -Format yyyyMMddHHmmss)"
    ./Scripts/rehearse.ps1 -Built -Mode room -Speed 8 -Bars 48 -Run $exampleRun
    $Example = "work/$exampleRun/Friend"
}
$verification = Get-Content -LiteralPath "$Example/verified.json" -Raw | ConvertFrom-Json
if ($verification.actor -ne 'friend' -or $verification.frames -ne 3177931 -or $verification.B_passages.Count -ne 2) {throw 'Verify the example first'}
New-Item -ItemType Directory -Path "$out/Example" -Force | Out-Null
foreach ($name in 'moves.jsonl','display.jsonl','levels.jsonl','master.wav','take.json','timeline.csv','timeline.actions.csv','timeline.entries.csv') {
    Copy-Item -LiteralPath (Join-Path $Example $name) -Destination "$out/Example"
}
cargo metadata --offline --locked --format-version 1 --filter-platform x86_64-pc-windows-msvc >work/metadata.json
if ($LASTEXITCODE -ne 0) {throw 'Metadata failed'}
if ($Trial) {node Scripts/notices.mjs $Trial} else {node Scripts/notices.mjs}
if ($LASTEXITCODE -ne 0) {throw 'Third-party notices failed'}
Copy-Item -LiteralPath $readerLicenses -Destination "$out/Notices"
$guides = @('Installation.md','Rekordbox.md','MIDI Learn.md','Performance.md')
Copy-Item -LiteralPath $guides -Destination $out
Copy-Item -LiteralPath 'START HERE.md','Rooms.md','Local tool.md','DDJ-FLX10.md','Library-and-pads.md','Display.md','Versions.md','Connections.md','ORIGINS.md','Scripts/Verify.ps1' -Destination $out
# Always package an explicit allowlist. Never read a working app's Data folder.
$files = $guides + $stemFiles + @('LibraryReader.exe','Notices/Reader licenses.txt','Selecta.exe','SelectaTool.exe','SelectaClock.exe','Rooms.md','Local tool.md','START HERE.md','DDJ-FLX10.md','Library-and-pads.md','Display.md','Versions.md','Connections.md','OpenVR/LICENSE','OpenVR/openvr_api.dll','ORIGINS.md','Verify.ps1','Crate/crate.json','Crate/studies.json','Notices/License texts.txt','Notices/Libraries.json')
foreach ($song in (Get-Content "$out/Crate/crate.json" -Raw | ConvertFrom-Json)) {
    if ($song.path -notmatch '^Selecta Lab - [A-Za-z ]+\.wav$') {throw 'Invalid crate name'}
    $files += "Crate/$($song.path)"
    if ((Get-FileHash -LiteralPath "$out/Crate/$($song.path)").Hash -ne $song.id) { throw "Edited demo $($song.path)" }
}
foreach ($song in (Get-Content "$out/Crate/studies.json" -Raw | ConvertFrom-Json)) {
    if ($song.path -notmatch '^Selecta Lab - [A-Za-z ]+\.ogg$') {throw 'Invalid study name'}
    $files += "Crate/$($song.path)"
    if ((Get-FileHash -LiteralPath "$out/Crate/$($song.path)").Hash -ne $song.id) { throw "Edited study $($song.path)" }
}
foreach ($name in 'moves.jsonl','display.jsonl','levels.jsonl','master.wav','take.json','timeline.csv','timeline.actions.csv','timeline.entries.csv') {
    $files += "Example/$name"
}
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
