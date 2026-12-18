param([string]$Python = $env:COMPANY_TOOL_PYTHON)
$ErrorActionPreference = 'Stop'
$root = Join-Path (Split-Path -Parent $PSScriptRoot) 'source'
if (-not $Python) { $Python = (Get-Command python.exe -ErrorAction Stop).Source }
& $Python (Join-Path $root 'local.py') start
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Start-Process 'http://127.0.0.1:18080/'
