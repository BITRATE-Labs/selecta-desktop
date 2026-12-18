# Build a standalone practice copy from the clean ZIP and the measured desktop
# rehearsals. Only synthetic library data is written, always in a new folder.
param([ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Run, [switch] $LinkTestAudio)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/release-path.ps1"
if ($LinkTestAudio -and !$Run) {throw 'Shared test audio is only allowed inside a disposable test copy'}
$release = (Resolve-Path $buildRoot).Path
$evidence = Join-Path $release 'Evidence'
$dest = if ($Run) { "work/$Run" } else { "$release/Practice" }
if (Test-Path -LiteralPath $dest) {throw "Choose a new location. $dest already exists."}
function Read-PracticeJson([string] $File) {
    Get-Content -LiteralPath $File -Raw -Encoding utf8 | ConvertFrom-Json -Depth 64
}
$archive = "$release/Selecta-win-x64.zip"
if ((Get-FileHash -LiteralPath $archive).Hash -ne (Get-Content "$release/Selecta-win-x64.sha256").Split(' ')[0]) {throw 'Package checksum mismatch'}
$root = (New-Item -ItemType Directory -Path $dest).FullName
[IO.Compression.ZipFile]::ExtractToDirectory($archive,$root)
$app = "$root/Selecta"
& "$app/Verify.ps1"
$lab = & "$PSScriptRoot/lab-app.ps1"
Copy-Item -LiteralPath "$lab/Crate" -Destination "$app/Crate" -Recurse
$data = (New-Item -ItemType Directory -Path "$app/Data").FullName
New-Item -ItemType File -Path "$data/.isolated" | Out-Null
$exe = (Get-FileHash -LiteralPath "$app/Selecta.exe").Hash.ToLowerInvariant()
$summary = [ordered]@{ exe_sha256=$exe; runs=[ordered]@{} }
$tool = "$app/SelectaTool.exe"
$proof = Read-PracticeJson "$evidence/LocalTool/shared-positions.json"
if (!$proof.ok -or $proof.tool_sha256 -ne (Get-FileHash -LiteralPath $tool).Hash) {throw 'Wrong set history tool'}
foreach ($session in 'Solo','Shared') {
    $role = if ($session -eq 'Solo') {'solo'} else {'friend'}
    $source = "$evidence/Desktop20/$session/$role"
    $actor = if ($session -eq 'Solo') {'solo'} else {'dj-2'}
    $recording = Read-PracticeJson "$source/take.json"
    $mix = Read-PracticeJson "$source/rotation.json"
    $desktop = Read-PracticeJson "$evidence/Desktop20/$session/desktop.json"
    if ($exe -ne $desktop.exe_sha256 -or $recording.frames -lt 57600000 -or $recording.actor -ne $actor -or !$recording.replay -or !$recording.wav) {
        throw "Unexpected recording for $session"
    }
    $key = "take-$([long][math]::Floor(1000 * $desktop.start))-$role"
    $target = (New-Item -ItemType Directory -Path "$data/Takes/$key" -Force).FullName
    $hashes = [ordered]@{}
    $files = @('take.json','moves.jsonl','display.jsonl','levels.jsonl','master.wav','writer.json')
    if ($session -eq 'Shared') { $files += 'room.json','overviews.json' }
    foreach ($file in $files) {
        $hashes[$file] = (Get-FileHash -LiteralPath "$source/$file").Hash.ToLowerInvariant()
        if ($LinkTestAudio -and $file -in 'master.wav','display.jsonl','levels.jsonl') {
            New-Item -ItemType HardLink -Path "$target/$file" -Target "$source/$file" | Out-Null
        } else {
            Copy-Item -LiteralPath "$source/$file" -Destination $target
        }
        if ((Get-FileHash -LiteralPath "$target/$file").Hash -ne $hashes[$file]) {throw "Copy mismatch for $session $file"}
    }
    if ($hashes['master.wav'] -ne $mix.masterSHA256) {throw "Audio mismatch for $session"}
    $summary.runs[$session] = [ordered]@{ take=$key; frames=$recording.frames; hashes=$hashes }
}

# Include an actual replay from the packaged two-client FLX10 test. Preserve
# the separate audio, meters and displayed state. Notes use action frames.
$partsSource = "$evidence/ControllerRoom/friend"
$partsProof = Read-PracticeJson "$evidence/ControllerRoom/verified.json"
$partsSession = Read-PracticeJson "$partsSource/duet-flx10-parts-friend.json"
$partsInfo = Read-PracticeJson "$partsSource/take.json"
$partsKey = $partsSession.take
if ($partsKey -notmatch '^take-[0-9]+-[a-f0-9]+$' -or !$partsSession.ok -or !$partsInfo.wav -or !$partsInfo.replay -or
    $partsInfo.actor -ne 'friend' -or $partsProof.results.friend.replayError -ne 0 -or $partsProof.hardware -or
    $partsProof.results.friend.frames -ne $partsInfo.frames) {
    throw 'Expected the isolated controller replay with its local WAV'
}
$events = @(Get-Content -LiteralPath "$partsSource/moves.jsonl" | ForEach-Object { $_ | ConvertFrom-Json })
$linked = @($events | Where-Object { $_.change.partner })
$opened = @($events | Where-Object { $_.change.op -eq 'fader' -and $_.change.side -eq 3 -and $_.change.value -eq 1 })
if (($linked.change.op -join ',') -ne 'split,copy_deck,beat_jump,pause' -or $linked[0].change.side -ne 1 -or
    $linked[0].change.value -ne 1 -or $opened.Count -ne 1 -or $linked[2].change.value -ne 4 -or
    $opened[0].at -le $linked[0].at -or $opened[0].at -ge $linked[2].at) {throw 'Controller demonstration changed'}
$partNotes = @(
    @{ at=$linked[0].at; favorite=$false; note='Drums move from deck 2 to 4. Both faders are down.' }
    @{ at=$opened[0].at; favorite=$false; note='Deck 4 opens. Hear the drums rejoin the rest of deck 2.' }
    @{ at=$linked[2].at; favorite=$false; note='One +4 beat jump moves decks 2 and 4 together.' }
)
$partsDest = (New-Item -ItemType Directory -Path "$data/Takes/$partsKey").FullName
$partsHashes = [ordered]@{}
foreach ($file in 'take.json','moves.jsonl','display.jsonl','levels.jsonl','master.wav') {
    $partsHashes[$file] = (Get-FileHash -LiteralPath "$partsSource/$file").Hash.ToLowerInvariant()
    Copy-Item -LiteralPath "$partsSource/$file" -Destination $partsDest
    if ((Get-FileHash -LiteralPath "$partsDest/$file").Hash -ne $partsHashes[$file]) {throw "Controller copy mismatch $file"}
}
$summary.runs.Parts = [ordered]@{ take=$partsKey; frames=$partsInfo.frames; hashes=$partsHashes; notes=$partNotes }
# Let the command line find the pair. Cue-only playback must be absent.
$key = $summary.runs.Shared.take
$analysis = & $tool overlaps $key | ConvertFrom-Json -Depth 64
if ($LASTEXITCODE -or $analysis.doubles.Count -ne $proof.pairIntervals) {throw 'Cannot read the shared set'}
$at = $proof.reviewAt
$pick = @($analysis.doubles | Where-Object { $_.start -le $at -and $_.end -gt $at })
if ($pick.Count -ne 1 -or ($pick[0].decks -join ',') -ne '1,2') {throw 'Expected one pair at the review point'}
$bars = $pick[0].sections[0].sources.from.bar
$ids = $pick[0].ids
$crate = Read-PracticeJson "$app/Crate/crate.json"
$titles = @(foreach ($id in $ids) { ($crate | Where-Object id -eq $id).title })
if (!$titles[0] -or !$titles[1] -or $titles[0] -eq $titles[1]) {throw 'The highlighted edits changed'}
$four = ($analysis.doubles | Where-Object { $_.start -gt $at -and ($_.decks -join ',') -eq '3,4' } | Select-Object -First 1).start
$active = @($analysis.entries | Where-Object { $_.start -le $four -and $_.end -gt $four })
if ($active.Count -ne 4 -or $four -ge $pick[0].end) {throw 'Expected a four-deck transition'}
$moments = @(
    @{ at=$at; favorite=$true; note="Deck 2 returns. $($titles[0]) is at bar $($bars[0]), $($titles[1]) at bar $($bars[1])." }
    @{ at=$four; favorite=$false; note='All four decks are on the master. Listen for deck 2 to leave first.' }
    @{ at=$pick[0].end; favorite=$false; note='Deck 2 is out. Follow the handoff to decks 3 and 4.' }
)
$firstOut = ($active | Sort-Object end | Select-Object -First 1)
if ($firstOut.deck -ne 2 -or $firstOut.end -ne $moments[-1].at) {throw 'Wrong end for the annotated overlap'}
$demo = @(
    @{ at=2118621; favorite=$false; note='Both drops land. Deck 1 gives the low end to deck 2.' }
    @{ at=2648276; favorite=$false; note='Listen to deck 1 alone for four bars.' }
    @{ at=2913103; favorite=$false; note='Deck 2 comes back for the last four bars.' }
)
@{ entries=@(); links=@(); favorites=@{ $key=$at }; moments=@{ $key=$moments; example=$demo; $partsKey=$partNotes } } |
    ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$data/collection.json" -Encoding utf8
$name = 'The last return'
$preview = & $tool playlist create $name @ids | ConvertFrom-Json -Depth 16
if ($LASTEXITCODE -or $preview.applied -or ($preview.after.ids -join ',') -ne ($ids -join ',')) {throw 'Playlist preview failed'}
$result = & $tool playlist --apply $preview.preview create $name @ids | ConvertFrom-Json -Depth 16
if ($LASTEXITCODE -or !$result.applied -or ($result.after.ids -join ',') -ne ($ids -join ',')) {throw 'Playlist creation failed'}
$history = & $tool history | ConvertFrom-Json -Depth 32
$full = $history.takes | Where-Object take -eq $key
$partReview = $history.takes | Where-Object take -eq $partsKey
if ($LASTEXITCODE -or $history.takes.Count -ne 4 -or $full.review.favorite -ne $at -or $full.review.moments.Count -ne 3 -or
    ($partReview.review.moments.at -join ',') -ne ($partNotes.at -join ',')) {
    throw 'Practice set did not reopen'
}
$summary.favorite = $at
$summary.moments = $moments
$summary.playlist = $result.after
$summary.titles = $titles
$summary | ConvertTo-Json -Depth 12 | Set-Content -Encoding utf8 -LiteralPath "$root/sets.json"
Write-Output "Ready, 2 long performances, 2 short examples, 9 notes and 1 playlist. Open $app/Selecta.exe."
