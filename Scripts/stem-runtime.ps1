# Stage the offline process and its fixed, individually verified runtime dependencies.
param([string]$Destination, [switch]$Fetch)
$ErrorActionPreference = 'Stop'
$base = Join-Path $PSScriptRoot '../work/StemEngine'
New-Item -ItemType Directory -Force -Path $base | Out-Null
function Assert-PartFile([string]$Name, [string]$Hash, [string]$Url) {
    $file = Join-Path $base $Name
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
        if (!$Fetch -or !$Url) {throw "Missing $Name. Run Scripts/stem-runtime.ps1 -Fetch to prepare the build cache."}
        curl.exe -fsSL --retry 6 --output "$file.part" $Url
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath "$file.part").Hash -ne $Hash) { throw "Download failed validation for $Name" }
        Move-Item -LiteralPath "$file.part" -Destination $file
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $Hash) { throw "Unexpected contents for $Name" }
}
$model = 'htdemucs_fixed.onnx'
$sourceModel = 'htdemucs_fp16weights.onnx'
$ort = 'onnxruntime-win-x64-1.24.4'
Assert-PartFile $sourceModel 'd05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a' "https://huggingface.co/StemSplitio/htdemucs-onnx/resolve/d54ed9eb60e258ea82131c6ee14578628816456a/$sourceModel"
if (!(Test-Path -LiteralPath "$base/$model")) {
    if ($Fetch) {
        python -I -m pip install --disable-pip-version --no-deps --only-binary=:all: --target "$PSScriptRoot/../work/stem-tools" onnx==1.17.0 numpy==2.2.6 protobuf==5.29.5
        if ($LASTEXITCODE) {throw 'Install the isolated ONNX build tools with Python 3.12 x64'}
    }
    python -I -B "$PSScriptRoot/prepare-model.py"
    if ($LASTEXITCODE) {throw 'Could not prepare Studio. Run Scripts/stem-runtime.ps1 -Fetch first.'}
}
Assert-PartFile $model '2695ac0db46a069085d855d8422ebc4a17717089e1dbccf91181de76b68ab94d'
Assert-PartFile 'HTDemucs-LICENSE.txt' 'CF9B17822D1FCD4FF32CCBE14183386FB3ADF6F2FF92DC184130823F7FC28173' 'https://raw.githubusercontent.com/facebookresearch/demucs/main/LICENSE'
if (!(Test-Path -LiteralPath "$base/$ort/lib/onnxruntime.dll")) {
    Assert-PartFile 'ort.zip' 'd2319fddfb6ea4db99ccc4b60c85c517bcd855721f5daa6a06d40d7cb2ee2357' "https://github.com/microsoft/onnxruntime/releases/download/v1.24.4/$ort.zip"
    Expand-Archive -LiteralPath "$base/ort.zip" -DestinationPath $base
}
Assert-PartFile "$ort/lib/onnxruntime.dll" 'B95EFB2113B603BBBF3F191061C5516A871ED546893C820E4F3B7B6C358DBF2A'
Assert-PartFile "$ort/LICENSE" 'C250D6278F0B47A6439FB7592B08B58A55EB9F535AA49A1DB63211C3F982B674'
Assert-PartFile "$ort/ThirdPartyNotices.txt" 'FB0AF774B4D7CFFC5B9D046F2AAEADE2F37DF2F80ABF8033C95DFFFCC77A8866'
if ($Destination) {
    New-Item -ItemType Directory -Force -Path "$Destination/StemEngine" | Out-Null
    Copy-Item -LiteralPath "$PSScriptRoot/../target/release/selecta-parts.exe" -Destination "$Destination/StemEngine/SelectaParts.exe"
    'StemEngine/SelectaParts.exe'
    foreach ($source in $model,'HTDemucs-LICENSE.txt',"$ort/lib/onnxruntime.dll","$ort/LICENSE","$ort/ThirdPartyNotices.txt") {
        Copy-Item -LiteralPath "$base/$source" -Destination "$Destination/StemEngine"
        'StemEngine/' + (Split-Path -Leaf $source)
    }
}
