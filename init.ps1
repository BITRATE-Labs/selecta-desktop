$ErrorActionPreference = 'Stop'
# On GitHub .github/actions/setup sets it.
if (!$env:GITHUB_ACTIONS) { $env:CARGO_HOME = Join-Path $PSScriptRoot 'work/cargo' }
$env:CARGO_BUILD_JOBS = '6'
$env:CARGO_NET_RETRY = '2'
$env:npm_config_cache = Join-Path $PSScriptRoot 'work/npm'
$env:npm_config_audit = 'false'
$env:npm_config_fund = 'false'
$env:npm_config_fetch_retries = '1'
$env:npm_config_update_notifier = 'false'
$env:CARGO_TARGET_DIR = Join-Path $PSScriptRoot 'target'
