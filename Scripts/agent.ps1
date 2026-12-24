# Local client for the running desktop. Never print the token or follow redirects.
[CmdletBinding()]
param(
    [Parameter(Mandatory,Position=0)]
    [ValidateSet('state','controls','visuals','ui','preview','take','click')]
    [string]$Action,
    [Parameter(Position=1)][string]$Name,
    [ValidateSet('simple','orbit')][string]$Venue='simple',
    [ValidateRange(0,10000)][int]$FadeMs=500,
    [ValidateRange(0,9007199254740991)][long]$Revision
)
$ErrorActionPreference='Stop'
$path=Join-Path $env:LOCALAPPDATA 'Selecta/Data/agent-local.json'
if (!(Test-Path -LiteralPath $path)) { throw 'No local agent address. Enable Agent control in Selecta under Audio outputs > OBS.' }
try {
    $address=Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    $port=[int]$address[0]
    $token=[string]$address[1]
} catch { throw 'Invalid local agent address.' }
if ($port -lt 1024 -or $port -gt 65535 -or $token -notmatch '^[a-fA-F0-9]{32}$') { throw 'Invalid local agent address.' }
$route=$Action.ToLowerInvariant()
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
$handler=[System.Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect=$false
$handler.UseProxy=$false
$client=[System.Net.Http.HttpClient]::new($handler)
$client.Timeout=[TimeSpan]::FromSeconds(8)
try {
    $url="http://127.0.0.1:$port/$token/$route"
    try {
        if ($body) {
            $content=[System.Net.Http.StringContent]::new(($body | ConvertTo-Json -Compress),[Text.Encoding]::UTF8,'application/json')
            $response=$client.PostAsync($url,$content).GetAwaiter().GetResult()
        } else {
            $response=$client.GetAsync($url).GetAwaiter().GetResult()
        }
        $result=$response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    } catch { throw 'No confirmed response from Selecta. Check agent access and read back state before retrying.' }
    if (!$response.IsSuccessStatusCode) { throw "Selecta returned $([int]$response.StatusCode). $($result.error)" }
    $result | ConvertTo-Json -Depth 40
} finally {
    $client.Dispose()
}
