# Check the local 0.5 delivery without starting the app, accessing audio
# devices or reading any user-created Data folders.
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$archive = & ./Scripts/verify-archive.ps1 | ConvertFrom-Json
if ($archive.matchedEntries -ne 58 -or $archive.extraProfiles -ne 0) {throw 'Unexpected ZIP contents'}
# Inspect the packaged kit. A DJ may have filled out a form in their own copy.
$root = & "$PSScriptRoot/release-path.ps1"
$kitPath = (Resolve-Path -LiteralPath "$root/FLX10-checks.zip").Path
if ((Get-FileHash -LiteralPath $kitPath).Hash -ne (Get-Content -LiteralPath "$root/FLX10-checks.sha256").Split(' ')[0]) { throw 'Equipment ZIP checksum' }
$kit = [IO.Compression.ZipFile]::OpenRead($kitPath)
try {
    $names = @('DDJ-FLX10.pdf','DDJ-FLX10.md','Hardware.md','check-jumps.ps1','measure-press.ps1',
        'SelectaMeasure.exe','Probe/Cue test.wav','blank-press-log.csv','Notices/Libraries.json','Notices/License texts.txt')
    $expected = @($names + 'SHA256SUMS.txt' | ForEach-Object { "Equipment/$_" })
    if (Compare-Object $expected @($kit.Entries.FullName)) { throw 'Unexpected equipment kit entries' }
    $reader = [IO.StreamReader]::new($kit.GetEntry('Equipment/SHA256SUMS.txt').Open())
    try { $lines = $reader.ReadToEnd().Trim().Split([char]10) } finally { $reader.Dispose() }
    if ($lines.Count -ne $names.Count) { throw 'Kit manifest length' }
    $meter = Get-Content -LiteralPath "$root/Evidence/Checks/meter.json" -Raw | ConvertFrom-Json
    $known = @{
       'SelectaMeasure.exe' = $meter.executable
       'Probe/Cue test.wav' = $meter.tone
       'DDJ-FLX10.md' = (Get-FileHash -LiteralPath 'DDJ-FLX10.md').Hash
       'Hardware.md' = (Get-FileHash -LiteralPath 'Hardware.md').Hash
    }
    foreach ($i in 0..($names.Count - 1)) {
        $name = $names[$i]
        $stream = $kit.GetEntry("Equipment/$name").Open()
        try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        if ($lines[$i].Trim() -ne "$hash  $name") { throw "Kit hash mismatch for $name" }
        if ($known.ContainsKey($name) -and $known[$name] -ne $hash) { throw "Kit test mismatch for $name" }
    }
} finally { $kit.Dispose() }
& "$root/Practice/Selecta/Verify.ps1"
if ($LASTEXITCODE) {throw 'Practice file mismatch'}
python -B Tests/grid-score-check.py
if ($LASTEXITCODE) {throw 'Grid and cue scoring regression'}
python -B Tests/clock-rates.py "$root/Evidence/Player/clock-rates" "$root/Selecta" --check-only
if ($LASTEXITCODE) {throw 'Device captures differ from the measured rates'}
node Scripts/check-v5.mjs
if ($LASTEXITCODE) {throw 'Evidence failed'}
