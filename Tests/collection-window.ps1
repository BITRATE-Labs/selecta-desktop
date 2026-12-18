# Use only a fresh portable copy and the synthetic collection created by
# Tests/playlist-scale.mjs --collection. Leave the software paused throughout.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Run,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Fixture
)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$buildRoot = & "$PSScriptRoot/../Scripts/release-path.ps1"
. "$PSScriptRoot/desk-window.ps1"
$meta = Get-Content -Raw -LiteralPath "work/$Fixture/large-playlist.json" | ConvertFrom-Json
if (!$meta.generated_metadata_only -or !$meta.order_verified -or $meta.edits -ne 23047) {
    throw 'Use a verified, generated collection with 23,047 edits'
}
$inputFile = (Resolve-Path -LiteralPath "work/$Fixture/Data/collection.json").Path
$archive = (Resolve-Path -LiteralPath "$buildRoot/Selecta-win-x64.zip").Path
if ((Get-FileHash $archive).Hash -ne (Get-Content "$buildRoot/Selecta-win-x64.sha256").Split(' ')[0]) { throw 'ZIP changed' }
$root = (New-Item -ItemType Directory -Path "work/$Run").FullName
[IO.Compression.ZipFile]::ExtractToDirectory($archive,$root)
$app = "$root/Selecta"
& "$app/Verify.ps1"
if ($LASTEXITCODE -or (Test-Path -LiteralPath "$app/Data")) {throw 'Expected a verified clean portable copy'}
New-Item -ItemType Directory -Path "$app/Data" | Out-Null
New-Item -ItemType File -Path "$app/Data/.isolated" | Out-Null
$exe = "$app/Selecta.exe"
$book = "$app/Data/collection.json"
Copy-Item -LiteralPath $inputFile -Destination $book
$info = Get-Content -LiteralPath $book -Raw -Encoding utf8 | ConvertFrom-Json -Depth 16
$list = $info.catalog.playlists[0]
if ($list.ids.Count -ne 23047 -or $info.entries.Count -ne 23047) {throw 'Wrong test library'}
foreach ($item in $info.entries) {
    if ($item.path -notmatch '^Generated/[0-9]+\.wav$' -or $item.title -notmatch '^Reflection [0-9]+$') {
        throw 'Only the synthetic collection is permitted'
    }
}
$searches = @(
    @{ text = 'Reflection 2047'; names = @('Reflection 2047 · Lumière','Reflection 2047 · 朝露') },
    @{ text = 'Reflection 11523'; names = @('Reflection 11523 · Lumière') },
    @{ text = 'Lumière 2047'; names = @('Reflection 2047 · Lumière') },
    @{ text = '朝露 2039'; names = @('Reflection 2039 · 朝露') }
)
$report = [ordered]@{
    external_ui = $true
    generated_metadata_only = $true
    exe_sha256 = (Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant()
    collection_edits = $info.entries.Count
    playlist_entries = $list.ids.Count
    searches = @()
    launches_ms = @()
}
$edit = [System.Windows.Automation.PropertyCondition]::new($byType,[System.Windows.Automation.ControlType]::Edit)
$namedSearch = [System.Windows.Automation.PropertyCondition]::new($byName,'Search')
$searchBox = [System.Windows.Automation.AndCondition]::new($edit,$namedSearch)
$lists = [System.Windows.Automation.PropertyCondition]::new($byName,'Track list')
$itemType = [System.Windows.Automation.PropertyCondition]::new($byType,[System.Windows.Automation.ControlType]::ListItem)
$valuePattern = [System.Windows.Automation.ValuePattern]::Pattern
function Get-SearchBoxes {
    $window.FindAll($desc, $searchBox)
}
function Test-SearchResults([int]$Pane) {
    $boxes = @(Get-SearchBoxes)
    if ($boxes.Count -ne 4) {return $false}
    $current = $boxes[$Pane].GetCurrentPattern($valuePattern).Current.Value
    if ($current -cne $searches[$Pane].text) {return $false}
    $grids = $window.FindAll($desc,$lists)
    if ($grids.Count -ne 4) {return $false}
    $actual = @($grids[$Pane].FindAll($desc,$itemType) | ForEach-Object { $_.Current.Name })
    $wanted = $searches[$Pane].names
    ($actual.Count -eq $wanted.Count -and ![bool](Compare-Object $actual $wanted -CaseSensitive))
}
function Wait-SearchResults([int]$Pane) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (Test-SearchResults $Pane) {return}
        Start-Sleep -Milliseconds 40
    } while ($timer.Elapsed.TotalSeconds -lt 12)
    $grids = $window.FindAll($desc,$lists)
    $values = @(Get-SearchBoxes | ForEach-Object { $_.GetCurrentPattern($valuePattern).Current.Value })
    $labels = @($grids[$Pane].FindAll($desc,$itemType) | ForEach-Object { $_.Current.Name })
    throw "Pane $Pane expected $($searches[$Pane].names). Observed $labels. Fields $values"
}
foreach ($attempt in 1..2) {
    $proc = Start-Process -FilePath $exe -WorkingDirectory $app -PassThru -WindowStyle Hidden
    try {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $anchor = if ($attempt -eq 1) {'Daybreak Wire'} else {'Reflection 11523'}
        $window = Wait-DeskLaunch $anchor
        $report.launches_ms += $sw.ElapsedMilliseconds
        if ($attempt -eq 1) {
            Invoke-DeskAction $list.name
            [void](Wait-DeskElement ('Options for ' + $list.name) -Button)
            $first = $info.entries.Where({$_.id -eq $list.ids[0]},'First')[0].title
            [void](Wait-DeskElement ('Track actions for ' + $first) -Button)
            Invoke-DeskAction 'Four panes'
            $watch = [Diagnostics.Stopwatch]::StartNew()
            while (@(Get-SearchBoxes).Count -ne 4) {
                if ($watch.Elapsed.TotalSeconds -gt 15) { throw 'Four search fields unavailable' }
                Start-Sleep -Milliseconds 50
            }
            # The second pane opens the portable practice playlist. Change
            # just that pane to All tracks before searching generated rows.
            $all = [System.Windows.Automation.PropertyCondition]::new($byName,'All tracks')
            $sources = $window.FindAll($desc,[System.Windows.Automation.AndCondition]::new($buttons,$all))
            if ($sources.Count -ne 4) { throw 'Expected a source list in every pane' }
            Invoke-DeskAction 'All tracks' $sources[1]
            foreach ($i in 0..3) {
                $box = @(Get-SearchBoxes)[$i].GetCurrentPattern($valuePattern)
                $latency = [Diagnostics.Stopwatch]::StartNew()
                $box.SetValue($searches[$i].text)
                Wait-SearchResults $i
                $report.searches += [ordered]@{
                    pane = $i+1
                    query = $searches[$i].text
                    matches = $searches[$i].names
                    observed_ms = $latency.ElapsedMilliseconds
                }
                "Found $($searches[$i].text) in $($latency.ElapsedMilliseconds) ms"
            }
        }
        foreach ($i in 0..3) {Wait-SearchResults $i}
        [void](Wait-DeskElement ('Options for ' + $list.name) -Button)
        if ($attempt -eq 2) { $report.restored = $true }
    } finally { Close-DeskTestWindow }
}
$after = Get-Content -Raw -LiteralPath $book -Encoding utf8 | ConvertFrom-Json -Depth 16
if (($after.catalog.playlists[0].ids -join ',') -cne ($list.ids -join ',')) {throw 'Desktop changed playlist order'}
$report.order_verified = $true
$report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath "$root/collection-window.json" -Encoding utf8
'PASS ordinary Windows search, playlist order and four independently restored panes'
