# Local client for the running desktop. Never print the token or follow redirects.
# `host` does the whole job: starts Selecta with Full access if it is not
# running, hosts a private room and prints the DJ link. `room` reports status.
# `access <level>` sets the remembered level (off, watch, play, full), also
# for a window that is already open. `set <key> -Value v` changes one setting.
# `act <selector> -Do set -Value v` drives any visible control (Full).
# `playlists [key]` lists; `playlist import -File C:\Sets\Friday.m3u8` and
# `playlist add|remove|move|create|rename|delete -Json '{...}'` edit.
# `record start|stop`, `eject 2`, `load <id>`, `obs on|off`, `dialog [button]`,
# `quit`; `do -Json '[{"op":"play","side":0}]'` sends any change.
[CmdletBinding()]
param(
    [Parameter(Mandatory,Position=0)]
    [ValidateSet('state','controls','visuals','ui','preview','take','click','act','room','host','room-settings','person','leave','settings','set','sharing','events','access','do','load','eject','playlists','playlist','record','obs','dialog','quit')]
    [string]$Action,
    # Layout name, selector, DJ name (host), role such as dj-2 (person),
    # setting key (set) or level (access).
    [Parameter(Position=1)][string]$Name,
    [ValidateSet('simple','orbit')][string]$Venue='simple',
    [ValidateRange(0,10000)][int]$FadeMs=500,
    [ValidateRange(0,9007199254740991)][long]$Revision,
    # host and room-settings: share the whole library with the room's DJs.
    [ValidateSet('','on','off')][string]$ShareLibrary='',
    # host and room-settings: every DJ controls every deck.
    [ValidateSet('','on','off')][string]$DeckControl='',
    # host and room-settings: accept listeners' requests to play automatically.
    [ValidateSet('','on','off')][string]$AutoApprove='',
    # host and room-settings: list publicly under this name.
    [string]$Public,
    # person: admit, deny, decks_on, decks_off, moderator, member, remove, owner, lead.
    # act: click, set, choose, type, key or drag.
    [string]$Do,
    # set and act: the value. JSON (true, 16, "text") or plain text.
    [string]$Value,
    # act -Do drag: the target selector.
    [string]$To,
    # set: allow a change that deletes data, such as lowering stem_cache.
    # person: needed for member, remove and owner. playlist remove and delete,
    # record stop, obs off, quit when it cuts something off, and a dialog
    # answer that goes ahead need it too.
    [switch]$Confirm,
    # leave: close the room for everyone first.
    [switch]$Close,
    # leave: even while a deck plays or this desk leads others.
    [switch]$Force,
    # set: JSON object of settings, for example '{"sync":true}'.
    # playlist: its fields. do: a list of actions.
    [string]$Json,
    # playlist import: the playlist file.
    [string]$File,
    [string]$Exe=(Join-Path $env:LOCALAPPDATA 'Programs/Selecta/Selecta.exe')
)
$ErrorActionPreference='Stop'

# Mirror the launcher's installed, portable and staged layouts. A single
# invocation stays with one profile even while waiting for a new window.
function Get-SelectaDataRoot([string]$Program) {
    $folder=Split-Path -Parent ([IO.Path]::GetFullPath($Program))
    if ((Split-Path -Leaf $folder) -cmatch '^[0-9a-f]{64}$') {
        $versions=Split-Path -Parent $folder
        $launcher=Split-Path -Parent $versions
        if ((Split-Path -Leaf $versions) -ceq 'Versions' -and [IO.File]::Exists((Join-Path $launcher 'Selecta.exe'))) {
            $folder=$launcher
        }
    }
    if ($folder -eq (Join-Path $env:LOCALAPPDATA 'Programs/Selecta') -and [IO.File]::Exists((Join-Path $folder 'Selecta.install'))) {
        return Join-Path $env:LOCALAPPDATA 'Selecta/Data'
    }
    Join-Path $folder 'Data'
}

function Assert-SelectaStorage([string]$Location, [bool]$Folder) {
    $item=Get-Item -LiteralPath $Location -Force
    if ($item.PSIsContainer -ne $Folder -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected link or file in Selecta profile storage.'
    }
}

function Get-SelectaProfile([string]$Base) {
    $entry=@{Root=$Base;Revision=[uint64]0}
    if (!(Test-Path -LiteralPath $Base)) { return $entry }
    Assert-SelectaStorage $Base $true
    $file=Join-Path $Base 'profiles.json'
    $profiles=Join-Path $Base 'Profiles'
    if (!(Test-Path -LiteralPath $file)) {
        if (Test-Path -LiteralPath $profiles) { throw 'The Selecta profile list is missing.' }
        return $entry
    }
    Assert-SelectaStorage $file $false
    if ((Get-Item -LiteralPath $file -Force).Length -gt 32768) { throw 'The Selecta profile list is too large.' }
    $index=Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
    $id=[string]$index.current
    if ($index.version -ne 1 -or $index.items[0].id -cne 'default' -or
        @($index.items | Where-Object { $_.id -ceq $id }).Count -ne 1) {
        throw 'Invalid Selecta profile list.'
    }
    $entry.Revision=[uint64]$index.revision
    if ($id -ceq 'default') { return $entry }
    if ($id -cnotmatch '\A[0-9a-f]{32}\z') { throw 'Invalid Selecta profile ID.' }
    Assert-SelectaStorage $profiles $true
    $target=Join-Path $profiles $id
    Assert-SelectaStorage $target $true
    $entry.Root=$target
    $entry
}

$dataRoot=Get-SelectaDataRoot $Exe
$selected=Get-SelectaProfile $dataRoot
$path=Join-Path $selected.Root 'agent-local.json'

function Read-Address {
    $current=Get-SelectaProfile $dataRoot
    if ($current.Root -ne $selected.Root -or $current.Revision -ne $selected.Revision) {
        throw 'The active Selecta profile changed. Run the command again.'
    }
    if (!(Test-Path -LiteralPath $path)) { throw 'No local agent address. Enable Agent control in Selecta under Settings > Privacy.' }
    Assert-SelectaStorage $path $false
    try {
        $address=Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
        $port=[int]$address[0]
        $token=[string]$address[1]
    } catch { throw 'Invalid local agent address.' }
    if ($port -lt 1024 -or $port -gt 65535 -or $token -notmatch '^[a-fA-F0-9]{32}$') { throw 'Invalid local agent address.' }
    "http://127.0.0.1:$port/$token/"
}

# Returns @{status; result}. Throws only when no answer arrived.
function Send-Agent([string]$route,$body,[int]$seconds=8) {
    $handler=[System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect=$false
    $handler.UseProxy=$false
    $client=[System.Net.Http.HttpClient]::new($handler)
    $client.Timeout=[TimeSpan]::FromSeconds($seconds)
    try {
        $url=(Read-Address)+$route
        try {
            if ($null -ne $body) {
                $content=[System.Net.Http.StringContent]::new(($body | ConvertTo-Json -Compress -Depth 10),[Text.Encoding]::UTF8,'application/json')
                $response=$client.PostAsync($url,$content).GetAwaiter().GetResult()
            } else {
                $response=$client.GetAsync($url).GetAwaiter().GetResult()
            }
            $result=$response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        } catch { throw 'No confirmed response from Selecta. Check agent access and read back state before retrying.' }
        @{status=[int]$response.StatusCode; result=$result}
    } finally {
        $client.Dispose()
    }
}
function Invoke-Agent([string]$route,$body,[int]$seconds=8) {
    $r=Send-Agent $route $body $seconds
    if ($r.status -ne 200) { throw "Selecta returned $($r.status). $($r.result.error)" }
    $r.result
}

function Read-Value {
    try { return $Value | ConvertFrom-Json -ErrorAction Stop } catch { return $Value }
}

function Get-RoomOptions {
    $o=@{}
    if ($ShareLibrary) { $o.share_library=($ShareLibrary -eq 'on') }
    if ($DeckControl) { $o.open_control=($DeckControl -eq 'on') }
    if ($AutoApprove) { $o.auto_approve=($AutoApprove -eq 'on') }
    if ($Public) { $o.public=$Public }
    $o
}

function Show-Room($room) {
    $people=@($room.people | Where-Object { $_ } | ForEach-Object { "$($_.name) ($($_.role), $($_.access)$(if (!$_.live) {', not live'}))" })
    if (!$room.in_room) { 'Room: not in a room (offline practice).'; return }
    "Room: $(if ($room.online) {'online'} else {'offline'}), you are $($room.role)."
    "People: $($people -join ', ')"
    if ($room.requests) { "Waiting to play: $($room.requests -join ', ')" }
    $s=$room.settings
    "Deck control for all DJs: $($s.open_control). Library shared: $($room.share_library). Auto-approve: $($s.auto_approve). Listed: $(if ($s.listing) {$s.listing} else {'no'})."
    if ($room.unconfirmed) { "Not confirmed yet: $($room.unconfirmed -join ', '). Run the same command again in a moment." }
    if ($room.invite.dj_link) { "DJ link: $($room.invite.dj_link)"; "Desktop link: $($room.invite.desktop_link)" }
    elseif ($room.invite.code) { "Room code: $($room.invite.code)" }
}

# Selecta holds this lock while it is only a tray icon.
function Test-Tray {
    $lock=Join-Path $dataRoot 'tray.lock'
    if (!(Test-Path -LiteralPath $lock)) { return $false }
    $file=[IO.File]::Open($lock,'Open','ReadWrite','ReadWrite')
    try { $file.Lock(0,1); $false } catch { $true } finally { $file.Dispose() }
}
# Wait for a running Selecta with its window up (GET /ui answers through it).
function Wait-Selecta([int]$seconds) {
    $until=(Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until) {
        try { if ((Send-Agent 'ui' $null 6).status -eq 200) { return } } catch {}
        Start-Sleep -Milliseconds 500
    }
    throw "Selecta did not answer within $seconds seconds. If it was already open, its agent access is Off: choose Full under Settings > Privacy > Agent control, or run: ./Scripts/agent.ps1 access full"
}

$route=$Action.ToLowerInvariant()
switch ($route) {
    'host' {
        if ([string]::IsNullOrWhiteSpace($Name)) { throw 'Supply the DJ name to show in the room, for example: ./Scripts/agent.ps1 host Home' }
        $wait=10
        # From the tray, starting Selecta again opens its window.
        if ((Test-Tray) -or !(Get-Process -Name Selecta -ErrorAction SilentlyContinue)) {
            if (!(Test-Path -LiteralPath $Exe)) { throw "Selecta is not installed at $Exe. Pass -Exe." }
            Start-Process -FilePath $Exe -ArgumentList @('--agent-access','full') -WorkingDirectory (Split-Path $Exe)
            'Started Selecta with Full access.'
            $wait=90
        }
        Wait-Selecta $wait
        $probe=Send-Agent 'room' $null 8
        if ($probe.status -ne 200) { throw "Selecta returned $($probe.status). $($probe.result.error)" }
        $options=Get-RoomOptions
        $room=$probe.result
        if ($room.in_room -and !$room.invite) {
            throw 'Selecta is running without Full access. Choose Full under Settings > Privacy > Agent control.'
        }
        if ($room.in_room) {
            $me=@($room.people | Where-Object { $_.role -eq $room.role })[0]
            if ($me.access -ne 'owner') { throw "Already in a room you do not own ($($room.role)). Leave it first." }
            'Already hosting this room.'
            if ($options.Count) { $room=Invoke-Agent 'room/settings' $options 30 }
        } else {
            $options.name=$Name
            $r=Send-Agent 'room/host' $options 90
            if ($r.status -ne 200) { throw "Selecta returned $($r.status). $($r.result.error)" }
            $room=$r.result
        }
        Show-Room $room
        return
    }
    'room' { Show-Room (Invoke-Agent 'room' $null); return }
    'room-settings' {
        $options=Get-RoomOptions
        if (!$options.Count) { throw 'Supply -ShareLibrary, -DeckControl, -AutoApprove or -Public.' }
        Show-Room (Invoke-Agent 'room/settings' $options 30); return
    }
    'person' {
        if ($Name -notmatch '^dj-\d+$' -or !$Do) { throw 'Supply a role and an action, for example: person dj-2 -Do owner' }
        $body=@{target=$Name; action=$Do}
        if ($Confirm) { $body.confirm=$true }
        Show-Room (Invoke-Agent 'room/person' $body 30); return
    }
    'leave' { Show-Room (Invoke-Agent 'room/leave' @{close=[bool]$Close; force=[bool]$Force} 30); return }
    'set' {
        if ($Name) {
            $body=@{}
            $body[$Name]=Read-Value
        } elseif ($Json) {
            $body=$Json | ConvertFrom-Json
        } else { throw "Supply a key and -Value, for example: set sync -Value true, or -Json '{""sync"":true}'" }
        if ($Confirm) { $body | Add-Member -NotePropertyName confirm -NotePropertyValue $true -Force }
        Invoke-Agent 'settings' $body | ConvertTo-Json -Depth 40; return
    }
    'act' {
        if (!$Name) { throw 'Supply a selector from: ./Scripts/agent.ps1 ui' }
        $body=@{selector=$Name; action=$(if ($Do) {$Do} else {'click'})}
        if ($PSBoundParameters.ContainsKey('Value')) { $body.value=Read-Value }
        if ($To) { $body.to=$To }
        Invoke-Agent 'act' $body | ConvertTo-Json -Depth 40; return
    }
    'do' {
        if (!$Json) { throw 'Supply -Json with a list of actions, for example ''[{"op":"play","side":0}]''' }
        $list=$Json | ConvertFrom-Json
        $r=Invoke-Agent 'do' @{actions=@($list)} 120
        $r | ConvertTo-Json -Depth 40
        if (!$r.ok) { throw 'Not every action was accepted.' }
        return
    }
    'load' {
        if (!$Name) { throw 'Supply a track id from the library.' }
        Invoke-Agent 'load' @{id=$Name} | ConvertTo-Json -Depth 40; return
    }
    'eject' {
        if ($Name -notmatch '^[1-8]$') { throw 'Supply a deck, for example: eject 2' }
        $r=Invoke-Agent 'do' @{actions=@(@{op='unload'; side=[int]$Name-1})}
        if (!$r.ok) { throw $r.results[0].error }
        "Deck $Name is empty."; return
    }
    'playlists' {
        $query=if ($Name) { '?key='+[uri]::EscapeDataString($Name) } else { '' }
        Invoke-Agent ('playlists'+$query) $null | ConvertTo-Json -Depth 40; return
    }
    'playlist' {
        if (!$Name) { throw 'Supply import, create, rename, add, remove, move or delete.' }
        $body=if ($Json) { $Json | ConvertFrom-Json } else { [pscustomobject]@{} }
        $body | Add-Member -NotePropertyName action -NotePropertyValue $Name.ToLowerInvariant() -Force
        if ($File) { $body | Add-Member -NotePropertyName path -NotePropertyValue (Convert-Path -LiteralPath $File) -Force }
        if ($Confirm) { $body | Add-Member -NotePropertyName confirm -NotePropertyValue $true -Force }
        Invoke-Agent 'playlists' $body 120 | ConvertTo-Json -Depth 40; return
    }
    'record' {
        if ($Name -notin 'start','stop') { throw 'Supply start or stop.' }
        $body=@{action=$Name.ToLowerInvariant()}
        if ($Confirm) { $body.confirm=$true }
        Invoke-Agent 'record' $body 60 | ConvertTo-Json; return
    }
    'obs' {
        if ($Name -notin 'on','off') { throw 'Supply on or off.' }
        $body=@{'obs.output'=($Name -eq 'on')}
        if ($Confirm) { $body.confirm=$true }
        $null=Invoke-Agent 'settings' $body 20
        "The OBS audio feed is $($Name.ToLowerInvariant())."; return
    }
    'dialog' {
        $body=$null
        if ($Name) {
            $body=@{button=$Name}
            if ($Confirm) { $body.confirm=$true }
        }
        Invoke-Agent 'dialog' $body | ConvertTo-Json -Depth 40; return
    }
    'quit' {
        $body=@{}
        if ($Confirm) { $body.confirm=$true }
        Invoke-Agent 'quit' $body | ConvertTo-Json; return
    }
    'access' {
        # Any level, from outside the agent API: the same as choosing it in
        # Agent control. A running window takes it over (single instance).
        if ($Name -notin 'off','watch','play','full') { throw 'Supply off, watch, play or full.' }
        if (!(Test-Path -LiteralPath $Exe)) { throw "Selecta is not installed at $Exe. Pass -Exe." }
        Start-Process -FilePath $Exe -ArgumentList @('--agent-access',$Name) -WorkingDirectory (Split-Path $Exe)
        # Read it back: the running window applies the hand-off on its own poll.
        $until=(Get-Date).AddSeconds(30)
        while ((Get-Date) -lt $until) {
            $now=$null
            try { $r=Send-Agent 'state' $null 4; if ($r.status -eq 200) { $now=$r.result.agent.level } } catch { if ($Name -eq 'off') { $now='off' } }
            if ($now -eq $Name) { "Agent access is $Name."; return }
            Start-Sleep -Milliseconds 500
        }
        throw "Selecta did not confirm agent access $Name. Check Settings > Privacy > Agent control."
    }
}
$body=$null
if ($route -in 'preview','take','click') {
    if ([string]::IsNullOrWhiteSpace($Name)) {throw 'Supply a saved layout name or a button selector.'}
    if ($route -eq 'click') {
        $body=@{selector=$Name}
    } else {
        $body=@{action=$route;venue=$Venue.ToLowerInvariant();name=$Name;fadeMs=$FadeMs}
        if ($PSBoundParameters.ContainsKey('Revision')) { $body.revision=$Revision }
        $route='scene'
    }
}
Invoke-Agent $route $body | ConvertTo-Json -Depth 40
