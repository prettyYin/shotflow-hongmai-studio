$ErrorActionPreference='Continue'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$state=Join-Path $root '.local\toolchain.json'
if(-not (Test-Path $state)){Write-Host '尚未执行“一键安装并启动.bat”。' -ForegroundColor Yellow; exit 1}
$toolchain=Get-Content $state -Raw | ConvertFrom-Json
& $toolchain.python (Join-Path $root 'local.py') doctor
& $toolchain.python (Join-Path $root 'local.py') status
Write-Host "`n最近日志：" -ForegroundColor Cyan
& $toolchain.python (Join-Path $root 'local.py') logs all --lines 30
