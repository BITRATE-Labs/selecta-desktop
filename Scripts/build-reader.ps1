param([string] $EnvDir = 'work/reader-env', [switch] $Restore)
$ErrorActionPreference='Stop'
Set-Location "$PSScriptRoot/.."
$env:PIP_DISABLE_PIP_VERSION_CHECK='1'
$env:PIP_CACHE_DIR=Join-Path $PWD 'work/reader-cache'
$env:PYINSTALLER_CONFIG_DIR=Join-Path $PWD 'work/reader-pyi'
$python=Join-Path $EnvDir 'Scripts/python.exe'
if ($Restore) {
    if (!(Test-Path $python)) {python -m venv $EnvDir}
    & $python -m pip install --only-binary=:all: -r Scripts/Rekordbox/requirements.txt
    if ($LASTEXITCODE) {throw 'Unable to set up the project library reader'}
}
if (!(Test-Path -LiteralPath $python)) {throw 'Pass -Restore to prepare the optional read-only library reader'}
& $python -m pip check
if ($LASTEXITCODE) {throw 'Library reader dependencies missing'}
$dist=Join-Path $PWD 'work/reader-dist'
& $python -B -m PyInstaller --noconfirm --noupx --onefile --name LibraryReader --specpath work/reader-build --workpath work/reader-build --distpath $dist --log-level WARN --copy-metadata pyrekordbox --hidden-import sqlalchemy.dialects.sqlite.pysqlcipher --hidden-import sqlcipher3.dbapi2 --exclude-module tkinter --exclude-module pytest --exclude-module IPython --exclude-module numpy.tests --exclude-module matplotlib Scripts/Rekordbox/read_library.py
if ($LASTEXITCODE) {throw 'Reading helper did not build'}
& $python -B Scripts/Rekordbox/notices.py "$dist/Reader licenses.txt"
if ($LASTEXITCODE) {throw 'Unable to gather library reader notices'}
Get-FileHash -LiteralPath "$dist/LibraryReader.exe" | Format-List Hash
