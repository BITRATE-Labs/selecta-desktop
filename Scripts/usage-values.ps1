# Put the usage reporting project into the environment, where Vite and Cargo
# both find it, or stop. Never prints a value (docs/Usage-analytics.md).
param([switch] $Optional)
$ErrorActionPreference = 'Stop'
$region, $token = 'VITE_SELECTA_POSTHOG_REGION', 'VITE_SELECTA_POSTHOG_TOKEN'
$root = Split-Path -Parent $PSScriptRoot
$ready = {
    # The same rule as src-tauri/src/analytics.rs and src/analytics-core.ts.
    [Environment]::GetEnvironmentVariable($region) -cmatch '\A(us|eu)\z' -and
    [Environment]::GetEnvironmentVariable($token) -cmatch '\Aphc_[A-Za-z0-9_-]{12,146}\z'
}
if (!(& $ready)) {
    $folders = @($root)
    # A worktree has no ignored files of its own. Look in the main one too.
    $common = git -C $root rev-parse --path-format=absolute --git-common-dir
    if (!$LASTEXITCODE) { $folders += Split-Path -Parent $common }
    $file = $folders | ForEach-Object { Join-Path $_ '.env.production.local' } |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($file) {
        foreach ($line in Get-Content -LiteralPath $file) {
            if ($line -cmatch "^\s*($region|$token)\s*=\s*[`"']?([^`"'\s]*)") {
                [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2])
            }
        }
    }
}
if (& $ready) { 'Usage reporting: configured' }
elseif ($Optional) { Write-Warning 'This build has no usage reporting.' }
else {
    throw "This release would have no usage reporting. Set $region and $token in the environment, in .env.production.local of the repository or its main worktree, or as GitHub repository variables. To build without them on purpose, add -WithoutUsageReporting."
}
