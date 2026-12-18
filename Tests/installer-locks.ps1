# Exercise real directory handles in a disposable installation only.
param([Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string] $Rehearsal,
      [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string] $Version,
      [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string] $Before)
$ErrorActionPreference = 'Stop'
$work = (Resolve-Path -LiteralPath "$PSScriptRoot/../work").Path
$root = (Resolve-Path -LiteralPath "$work/$Rehearsal").Path
$parent = Join-Path $root 'Programs'
$program = Join-Path $parent 'Selecta'
$setup = Join-Path $root 'DryRunSetup.exe'
if ((Split-Path -Parent $root) -ne $work) {throw 'Use the project rehearsal folder'}
foreach($name in $root,$parent,$program,$setup) {
    if ((Get-Item -LiteralPath $name -Force).LinkType) {throw 'The rehearsal must not use linked paths'}
}
if ((Get-FileHash -LiteralPath "$program/Selecta.exe").Hash -ne $Before) {throw 'Unexpected seed application'}
if ((Get-FileHash -LiteralPath $setup).Hash -ne (Get-Content -LiteralPath "$setup.sha256").Split(' ')[0]) {
    throw 'Unexpected rehearsal setup'
}
if (!('Selecta.Rehearsal.Folder' -as [type])) {
    Add-Type -Namespace Selecta.Rehearsal -Name Folder -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(
  string path, uint access, uint share, System.IntPtr security, uint creation, uint flags, System.IntPtr template);
'@
}
function Open-TrialDirectory([string] $Path) {
    # Directory list access, share read/write but withhold share-delete.
    $handle = [Selecta.Rehearsal.Folder]::CreateFileW($Path,1,3,[IntPtr]::Zero,3,0x02000000,[IntPtr]::Zero)
    if ($handle.IsInvalid) {throw 'Unable to hold the test directory'}
    $handle
}

# A leftover extraction has no authority over this attempt. Never reuse it.
$leftover = New-Item -ItemType Directory -Path "$program.next-$Version"
$canary = Join-Path $leftover 'Keep.txt'
Set-Content -LiteralPath $canary -Value 'Previous partial attempt' -NoNewline
foreach($phase in 'current','pending','temporary') {
    $hold = $null
    $child = $null
    try {
        if ($phase -ne 'pending') { $hold = Open-TrialDirectory $program }
        $child = Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -PassThru
        $pending = "$program.next-$Version-$($child.Id)"
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $path = if ($phase -eq 'pending') { $pending } else { "$pending/Uninstall.exe" }
        while (!(Test-Path -LiteralPath $path)) {
            if ($child.HasExited) { throw "$phase installer exited before staging ($($child.ExitCode))" }
            if ($watch.Elapsed.TotalSeconds -gt 120) {throw 'Staging timed out'}
            Start-Sleep -Milliseconds 20
        }
        if ($phase -eq 'pending') { $hold = Open-TrialDirectory $pending }
        if ($phase -eq 'temporary') {
            Start-Sleep -Milliseconds 550
            if ($child.HasExited) {throw 'Setup did not wait on a temporary lock'}
            $hold.Dispose()
            $hold = $null
        }
        if (!$child.WaitForExit(120000)) {throw 'Locked package did not finish'}
        $rc = $child.ExitCode
    } finally {
        if ($null -ne $hold) {$hold.Dispose()}
        if ($null -ne $child) {$child.Dispose()}
    }
    if ((Get-Content -LiteralPath $canary -Raw) -ne 'Previous partial attempt') {throw 'Setup reused a stale folder'}
    if ($phase -eq 'temporary') {
        if ($rc -ne 0) {throw "Upgrade after temporary lock failed ($rc)"}
    } else {
        if ($rc -ne 6) {throw "Expected busy directory ($phase), got $rc"}
        if ((Get-FileHash -LiteralPath "$program/Selecta.exe").Hash -ne $Before -or (Test-Path -LiteralPath "$program.before-$Version")) {
            throw 'A locked folder prevented recovery of the original installation'
        }
        if ((Test-Path -LiteralPath $pending) -and (Get-ChildItem -LiteralPath $pending -Force)) {
            throw 'A locked operation left a partial program behind'
        }
        if ((Get-Content -LiteralPath "$program/Old.txt" -Raw) -ne 'Unrelated file') {throw 'Original files lost after rollback'}
    }
    "Folder lock $phase passed ($rc)"
}
