$ErrorActionPreference = 'Stop'
$buildDirectory = Join-Path ([IO.Path]::GetTempPath()) ('l-jijeok-build-' + [guid]::NewGuid())
$dist = Join-Path $buildDirectory 'dist'
$work = Join-Path $buildDirectory 'work'
$download = Join-Path $PSScriptRoot 'download'
New-Item -Path $buildDirectory -ItemType Directory | Out-Null
New-Item -Path $download -ItemType Directory -Force | Out-Null

$assets = foreach ($name in @('index.html', 'style.css', 'app.js')) {
    '--add-data'
    (Join-Path $PSScriptRoot $name) + ':.'
}
python -m PyInstaller --noconfirm --onefile --windowed --noupx --exclude-module PySide6 --log-level WARN --name L-Jijeok-PC --distpath $dist --workpath $work --specpath $buildDirectory @assets (Join-Path $PSScriptRoot 'app.py')
if ($LASTEXITCODE -ne 0) {
    throw 'PC 실행 파일 패키징에 실패했습니다.'
}

$exe = Join-Path $dist 'L-Jijeok-PC.exe'
$zip = Join-Path $download 'L-Jijeok-PC.zip'
Compress-Archive -LiteralPath $exe -DestinationPath $zip -Force -CompressionLevel Optimal
Get-Item -LiteralPath $exe, $zip
