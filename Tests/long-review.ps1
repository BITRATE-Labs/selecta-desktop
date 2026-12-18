# A fresh, ordinary ZIP launch. No lab mode, browser connection or global input.
# Inspect only the program opened by this test. Never invoke Play or Listen.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Run,
    [ValidateSet('Solo','Shared','Friend20','Example','Practice')][string] $Case = 'Shared',
    [switch] $LinkTestAudio
)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/../Scripts/release-path.ps1"
. "$PSScriptRoot/desk-window.ps1"
$practice = $Case -eq 'Practice'
if ($practice) {
    & ./Scripts/practice.ps1 -Run $Run -LinkTestAudio:$LinkTestAudio
    $root = (Resolve-Path -LiteralPath "work/$Run").Path
} else {
    $root = (New-Item -ItemType Directory -Path "work/$Run").FullName
}
$casePath = switch ($Case) {
    'Solo'   { "$buildRoot/Evidence/Desktop20/Solo/solo" }
    'Shared' { "$buildRoot/Evidence/Desktop20/Shared/friend" }
    'Practice' { "$buildRoot/Evidence/Desktop20/Shared/friend" }
    'Friend20' { "$buildRoot/Evidence/Friend20/Friend" }
    'Example' { "$buildRoot/Evidence/DoubleFriend/Friend" }
}
$source = (Resolve-Path -LiteralPath $casePath).Path
function Read-LocalReport([string]$path) {
    Get-Content -Raw -LiteralPath $path -Encoding utf8 | ConvertFrom-Json -Depth 32
}
function Format-FrameTime([long]$frame) {
    $ms = [long][Math]::Floor($frame / 48.0 + 0.5)
    [TimeSpan]::FromMilliseconds($ms).ToString('mm\:ss\.fff')
}

$info = Read-LocalReport "$source/take.json"
$isExample = $Case -eq 'Example'
if (!$info.wav -or !$info.replay) { throw 'Replay with master required' }
if ($isExample) {
    if ($info.frames -ne 3177931) {throw 'Expected the exact 48-bar double'}
} elseif ($info.frames -lt 57600000) {throw 'Expected a full 20-minute take'}
if ($isExample -or $Case -eq 'Friend20') {
    $proof = Read-LocalReport "$source/verified.json"
    $lastEntry = $proof.B_passages[-1][0]
    $count = $proof.B_passages.Count
} else {
    $proof = Read-LocalReport "$source/rotation.json"
    $count = $proof.entries[1]
    $lastEntry = (Get-Content -LiteralPath "$source/moves.jsonl" |
        ForEach-Object { $_ | ConvertFrom-Json } |
        Where-Object { $_.change.side -eq 1 -and $_.change.op -eq 'fader' -and $_.change.value -eq 0.6 } |
        Select-Object -Last 1).at
}
if (!$lastEntry -or ($isExample -and $count -ne 2) -or (!$isExample -and $count -lt 12)) { throw 'Expected a late entry on deck 2' }
$position = Format-FrameTime $lastEntry
$duration = Format-FrameTime $info.frames
$app = "$root/Selecta"
$archive = (Resolve-Path -LiteralPath "$buildRoot/Selecta-win-x64.zip").Path
if ((Get-FileHash $archive).Hash -ne (Get-Content "$buildRoot/Selecta-win-x64.sha256").Split(' ')[0]) { throw 'ZIP changed' }
if (!$practice) { [IO.Compression.ZipFile]::ExtractToDirectory($archive,$root) }
$exe = Join-Path $app 'Selecta.exe'
& "$app/Verify.ps1"
if ($practice) {
    $bundle = Read-LocalReport "$root/sets.json"
    $key = $bundle.runs.Shared.take
    $take = "$app/Data/Takes/$key"
    if ($bundle.favorite -ne $lastEntry) {throw 'Unexpected practice favorite'}
} else {
    if (Test-Path -LiteralPath "$app/Data") {throw 'Expected a clean portable directory'}
    New-Item -ItemType Directory -Path "$app/Data" | Out-Null
    New-Item -ItemType File -Path "$app/Data/.isolated" | Out-Null
    if ($isExample) {
        $key = 'example'
        $take = "$app/Example"
    } else {
        $key = 'take-1797282000000-performance'
        $take = (New-Item -ItemType Directory -Path "$app/Data/Takes/$key" -Force).FullName
    }
}
# The example ships beside Crate. Its empty profile acquires Takes on first launch.
$originalTakes = @()
if (!$isExample) { $originalTakes = @(Get-ChildItem -LiteralPath "$app/Data/Takes" -Directory -Name) }
$hashes = [ordered]@{}
$files = @('take.json','moves.jsonl','display.jsonl','levels.jsonl','master.wav')
if ($Case -in 'Shared','Practice') { $files += 'room.json','overviews.json' }
foreach ($file in $files) {
    $hashes[$file] = (Get-FileHash -LiteralPath "$source/$file").Hash
    if (!$isExample -and !$practice) {
        if ($LinkTestAudio -and $file -in 'master.wav','levels.jsonl','display.jsonl') {
            New-Item -ItemType HardLink -Path "$take/$file" -Target "$source/$file" | Out-Null
        } else {
            Copy-Item -LiteralPath "$source/$file" -Destination $take
        }
    }
    if ((Get-FileHash -LiteralPath "$take/$file").Hash -ne $hashes[$file]) {throw "Replay input mismatch $file"}
}
$report = [ordered]@{
    external_ui = $true
    case = $Case
    exe_sha256 = (Get-FileHash $exe).Hash.ToLowerInvariant()
    frames = $info.frames
    expected = $lastEntry
    target = "$position / $duration"
    entries_B = $count
    launches = @()
    saved = $false
}
function Assert-DeskPosition {
    $scrub = Wait-DeskElement 'Replay time'
    $range = $scrub.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $max = $range.Current.Maximum
        $value = $range.Current.Value
        # WebView2 can round large ranges to float32. Verify the exact
        # sample independently from the saved bookmark and exported CSV.
        if ([Math]::Abs($max - $info.frames) -le 3 -and [Math]::Abs($value - $lastEntry) -le 3) {
            $report.launches[-1].readback = $value
            Write-Output "Replay time $value / $max"
            return
        }
        Start-Sleep -Milliseconds 100
    } while($clock.Elapsed.TotalSeconds -lt 5)
    throw "Expected $lastEntry of $($info.frames) frames. Saw $value of $max"
}
function Test-PausedReview {
    $listen = Wait-DeskElement 'Listen' -Button
    if (!$listen.Current.IsEnabled) {throw 'Local edits unavailable'}
    foreach($letter in '1','2','3','4'){
        $transport = Get-DeskElement "Play $letter" -Button
        if (!$transport) { $transport = Get-DeskElement "Pause $letter" -Button }
        if (!$transport -or $transport.Current.IsEnabled) {throw "Live transport exposed in review on $letter"}
    }
}

function Test-ControllerReplay($Reviews) {
    # The desktop orders take folders newest first. Find the identified
    # replay by that same order and confirm the duration before seeking.
    $demo = $bundle.runs.Parts
    $keys = @($key) + @(($originalTakes + @('example')) | Where-Object {$_ -ne $key} | Sort-Object -Descending)
    $n = [array]::IndexOf($keys,$demo.take)
    if ($n -lt 0 -or !$demo.frames -or $demo.notes.Count -ne 3) {throw 'Missing controller example'}
    Invoke-DeskAction 'Review' $Reviews[$n]
    Test-PausedReview
    $scrub = Wait-DeskElement 'Replay time'
    $range = $scrub.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
    if ($range.Current.Maximum -ne $demo.frames) {throw 'Controller example duration differs'}
    $positions = @()
    foreach ($note in $demo.notes) {
        Invoke-DeskAction 'Notes'
        [void](Wait-DeskElement 'Edit' -Button)
        $match = @($window.FindAll($desc,$buttons) | Where-Object { $_.Current.Name.Contains($note.note) })
        if ($match.Count -ne 1) {throw "Missing controller note $($note.note)"}
        Invoke-DeskAction $match[0].Current.Name $match[0]
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $expectedTime = "$(Format-FrameTime $note.at) / $(Format-FrameTime $demo.frames)"
        $readback = $null
        $shown = $false
        do {
            # Reacquire the live accessibility element after the note list
            # closes. Record both the visible clock and the exact frame.
            $current = Get-DeskElement 'Replay time'
            if ($current) {
                $fresh = $current.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
                $readback = $fresh.Current.Value
                if ($readback -eq $note.at) {
                    # The accessible clock can be split into two text nodes.
                    # Require both labels together, never infer the position
                    # from a note button that also contains the timestamp.
                    $textCondition = [System.Windows.Automation.PropertyCondition]::new($byType,[System.Windows.Automation.ControlType]::Text)
                    $clockLabels = @($window.FindAll($desc,$textCondition) | ForEach-Object { $_.Current.Name.Trim() } |
                        Where-Object { $_ -match '^\d\d:\d\d\.\d\d\d(\s*/\s*\d\d:\d\d\.\d\d\d)?$' })
                    $shown = $clockLabels -contains $expectedTime -or ($clockLabels -join ' / ').Contains($expectedTime)
                    if ($shown) {break}
                }
            }
            Start-Sleep -Milliseconds 120
        } while ($timer.Elapsed.TotalSeconds -lt 7)
        $old = try { $range.Current.Value } catch { 'retired' }
        Write-Output "Controller note $($note.at). Previous element $old, current element $readback, visible $shown, expected $expectedTime"
        if ($readback -ne $note.at -or !$shown) {
            $seen = $window.FindAll($desc, [System.Windows.Automation.Condition]::TrueCondition) |
                ForEach-Object { $_.Current.Name } | Where-Object { $_ -match '(\d\d:\d\d\.|Controls shown|Replay time|Save note)' }
            Write-Output "Clock text $($clockLabels -join ' | '). Accessible names $($seen -join ' | ')"
            throw "Controller jump expected $($note.at), saw $readback, visible $shown"
        }
        $positions += $readback
        Test-PausedReview
    }
    $report.partTargets = $positions
    Invoke-DeskAction 'Leave review'
    [void](Wait-DeskElement 'B2B' -Button)
    Invoke-DeskAction 'Recordings'
    [void](Wait-DeskElement 'Review' -Button)
}

$tool = Join-Path $app 'SelectaTool.exe'
if ($isExample) {
    # Use the overlap itself as input. This runs against the new extraction.
    $overlaps = & $tool overlaps example | ConvertFrom-Json -Depth 40
    if ($LASTEXITCODE -or $overlaps.doubles.Count -ne 2) {throw 'Cannot query bundled overlaps'}
    $ids = $overlaps.doubles[0].ids
    $report.cli_sha256 = (Get-FileHash -LiteralPath $tool).Hash.ToLowerInvariant()
}
foreach ($attempt in 1..2) {
    $proc = Start-Process -FilePath $exe -WorkingDirectory $app -PassThru -WindowStyle Hidden
    try {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $window = Wait-DeskLaunch 'Daybreak Wire'
        if ($isExample -and $attempt -eq 1) {
            $preview = & $tool playlist create 'Another pass' @ids | ConvertFrom-Json -Depth 20
            if ($LASTEXITCODE -or $preview.applied) {throw 'CLI preview changed the open library'}
            $refusal = & $tool playlist --apply $preview.preview create 'Another pass' @ids 2>&1
            if (!$LASTEXITCODE -or ("$refusal" -notmatch 'library is in use')) {throw "Active library lock failed. $refusal"}
            $report.refused_live_edit = $true
            Write-Output 'Read while open, refused a live edit'
        } elseif ($isExample -or $practice) {
            $playlistName = if ($practice) { 'The last return' } else { 'Another pass' }
            Invoke-DeskAction $playlistName
            [void](Wait-DeskElement "Options for $playlistName" -Button)
            $rows = [System.Windows.Automation.PropertyCondition]::new($byType,[System.Windows.Automation.ControlType]::ListItem)
            $clock = [Diagnostics.Stopwatch]::StartNew()
            $order = @()
            do {
                $list = Wait-DeskElement 'Track list'
                $order = @($list.FindAll($desc,$rows) | ForEach-Object { $_.Current.Name })
                if ($order.Count -eq 2) { break }
                Start-Sleep -Milliseconds 100
            } while ($clock.Elapsed.TotalSeconds -lt 8)
            $wanted = if ($practice) { ($bundle.titles | ForEach-Object {"$_ · Selecta Lab"}) -join '|' } else { 'Glass Orchard · Selecta Lab|Daybreak Wire · Selecta Lab' }
            if (($order -join '|') -ne $wanted) {throw "Unexpected playlist rows. $order"}
            $report.playlist_order = $order
            $report.playlist_opened = $true
        }
        Invoke-DeskAction 'Recordings'
        [void](Wait-DeskElement 'Review' -Button)
        $startMs = $sw.ElapsedMilliseconds
        Write-Output "Started fresh test process $($proc.Id) and confirmed Takes in $startMs ms"
        $opening = [Diagnostics.Stopwatch]::StartNew()
        if ($practice) {
            $reviews = @($window.FindAll($desc,$buttons) | Where-Object { $_.Current.Name -eq 'Review' })
            if ($reviews.Count -ne 4) {throw 'Missing long take or demo'}
            $report.listed = $reviews.Count
            if ($attempt -eq 1) { Test-ControllerReplay $reviews }
        }
        Invoke-DeskAction 'Review'
        Test-PausedReview
        $report.launches += [ordered]@{pid=$proc.Id; startup_ms=$startMs; opened_ms=$opening.ElapsedMilliseconds; peak_working_set=$proc.PeakWorkingSet64}
        if ($attempt -eq 1 -and $practice) {
            Assert-DeskPosition
            [void](Wait-DeskElement 'Unmark' -Button)
            Invoke-DeskAction 'Notes'
            [void](Wait-DeskElement 'Edit' -Button)
            $noteButtons = @($window.FindAll($desc,$buttons) | ForEach-Object { $_.Current.Name })
            foreach ($m in $bundle.moments) {
                $matched = @($noteButtons | Where-Object { $_.Contains($m.note) })
                if ($matched.Count -ne 1 -or !$matched[0].Contains((Format-FrameTime $m.at))) {throw "Missing review point $($m.note). $noteButtons"}
            }
            $report.notes = $bundle.moments
        } elseif ($attempt -eq 1) {
            Invoke-DeskAction "$count · $position"
            Assert-DeskPosition
            Invoke-DeskAction 'Favorite here'
            [void](Wait-DeskElement 'Unmark' -Button)
        } else {
            Assert-DeskPosition
            [void](Wait-DeskElement 'Unmark' -Button)
            $report.restored = $true
            Invoke-DeskAction 'Export CSV'
            $csv = "$app/Data/Exports/$key.entries.csv"
            $sw.Restart()
            while (!(Test-Path -LiteralPath $csv) -and $sw.Elapsed.TotalSeconds -lt 40) {Start-Sleep -Milliseconds 200}
            [void](Wait-DeskElement 'Export CSV' -Button)
            $entries = @(Import-Csv -LiteralPath $csv)
            $onB = @($entries | Where-Object {$_.deck -eq '2'})
            if ($onB.Count -ne $count -or [long]$onB[-1].first_frame -ne $lastEntry) {throw 'Exported entry differs'}
            $report.exported = $entries.Count
            Invoke-DeskAction 'Try again · save replay'
            [void](Wait-DeskElement 'B2B' -Button)
            foreach ($letter in '1','2','3','4') { [void](Wait-DeskElement "Play $letter" -Button) }
            $sw.Restart()
            do {
                $finish = $window.FindAll($desc,$buttons) | Where-Object { $_.Current.Name -like 'Stop *' } | Select-Object -First 1
                if ($finish) {break}
                Start-Sleep -Milliseconds 120
            } while ($sw.Elapsed.TotalSeconds -lt 6)
            if (!$finish) {throw 'Separate take never started'}
            $finish.GetCurrentPattern($invoke).Invoke()
            [void](Wait-DeskElement 'Record' -Button)
        }
    } catch {
        Write-Output "Failed on launch $attempt at line $($_.InvocationInfo.ScriptLineNumber). $($_.Exception.Message)"
        throw
    } finally {
        Close-DeskTestWindow
    }
    $collection = Read-LocalReport "$app/Data/collection.json"
    if ($collection.favorites.$key -ne $lastEntry) {throw 'Bookmark mismatch'}
    if ($isExample -and $attempt -eq 1) {
        $preview = & $tool playlist create 'Another pass' @ids | ConvertFrom-Json -Depth 20
        $result = & $tool playlist --apply $preview.preview create 'Another pass' @ids | ConvertFrom-Json -Depth 20
        if ($LASTEXITCODE -or !$result.applied -or ($result.after.ids -join ',') -ne ($ids -join ',')) {throw 'Playlist apply failed'}
        $report.playlist = $result.after
    } elseif ($isExample -and ($collection.catalog.playlists[0].ids -join ',') -ne ($ids -join ',')) {
        throw 'Playlist order changed after launch'
    }
}
$new = @(Get-ChildItem -LiteralPath "$app/Data/Takes" -Directory | Where-Object { $_.Name -notin $originalTakes })
if ($new.Count -ne 1) {throw 'Expected one additional take'}
$newInfo = Read-LocalReport (Join-Path $new[0].FullName 'take.json')
if (!$newInfo.replay -or $newInfo.wav -or $newInfo.actor -ne 'solo') {throw 'Retry should start an offline replay only'}
$retry = Get-Content -LiteralPath (Join-Path $new[0].FullName 'moves.jsonl') -TotalCount 1 | ConvertFrom-Json
$at = (Get-Content -LiteralPath "$source/moves.jsonl" | ForEach-Object { $_ | ConvertFrom-Json } |
    Where-Object { $_.at -le $lastEntry } | Select-Object -Last 1).board
for($i=0;$i -lt 4;$i++) {
    $d = $retry.board.decks[$i]
    if ($d.playing -or $d.id -ne $at.decks[$i].id -or $d.pos -ne $at.decks[$i].marks.cue) {throw "Incorrect retry on $i"}
}
foreach ($file in $hashes.Keys) {
    if ((Get-FileHash -LiteralPath "$take/$file").Hash -ne $hashes[$file]) {throw "Replay changed $file"}
}
$report.retry = $new[0].Name
$report.retry_cues = @($retry.board.decks | ForEach-Object { @{"id"=$_.id; "position"=$_.pos} })
$report.retry_frames = $newInfo.frames
$report.preserved = $hashes
$report.saved = $true
$report | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 "$root/reopened.json"
Write-Output "PASS normal launch, $Case, late deck 2 entry $count at $position, bookmark restored, separate paused retry"
