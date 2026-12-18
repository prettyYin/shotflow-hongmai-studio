$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$toolchain=Get-Content (Join-Path $root '.local\toolchain.json') -Raw | ConvertFrom-Json
& $toolchain.python (Join-Path $root 'local.py') stop
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
Write-Host '镜策 ShotFlow 已停止，素材、数据库和历史结果均已保留。' -ForegroundColor Green
