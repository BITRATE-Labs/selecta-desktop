# The SteamVR adapter compiles against the header in source control.
# Only packaging needs the runtime. Cache its unmodified Windows release.
$ErrorActionPreference = 'Stop'
$version = '2.18.4'
$hash = '5D2AB20DB40A68D5042AE52B1CAAEABE55E9DF09FFE9445AE07E1A3969EF7135'
$folder = Join-Path $PSScriptRoot "../src-tauri/vendor/openvr-$version"
$target = Join-Path $folder 'openvr_api.dll'
if (Test-Path -LiteralPath $target) {
    if ((Get-FileHash -LiteralPath $target).Hash -ne $hash) {throw 'OpenVR runtime mismatch'}
    return
}
$tmp = Join-Path $folder "openvr-$([guid]::NewGuid()).part"
try {
    $url = "https://raw.githubusercontent.com/ValveSoftware/openvr/v$version/bin/win64/openvr_api.dll"
    curl.exe --fail --silent --show-error --location --proto '=https' --retry 6 --output $tmp $url
    if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $tmp).Hash -ne $hash) {throw 'OpenVR download failed validation'}
    [IO.File]::Move($tmp, $target)
} finally {
    if (Test-Path -LiteralPath $tmp) {Remove-Item -LiteralPath $tmp}
}
