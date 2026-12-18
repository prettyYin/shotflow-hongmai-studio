param([switch]$Stop)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$node = Join-Path $root 'runtime\node.exe'
if (!(Test-Path $node)) { $node = 'E:\Environment\Nodejs\node.exe' }
$uv = 'E:\Environment\Python312\Scripts\uv.exe'
$apps = @(
    @{ Port = 3250; Script = 'apps\v3-voice-clone\server.js' }
    @{ Port = 3260; Script = 'apps\shotflow-4\studio-v11.js' }
)

function Get-Listener($port) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique
}

function Test-Owner($processId, $scriptPath) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    $process.ExecutablePath -ieq $node -and $process.CommandLine -like ('*' + [WildcardPattern]::Escape($scriptPath) + '*')
}

$started = @()
try {
    foreach ($app in $apps) {
        $scriptPath = Join-Path $root $app.Script
        foreach ($processId in @(Get-Listener $app.Port)) {
            if (Test-Owner $processId $scriptPath) {
                if ($Stop) { Stop-Process -Id $processId }
            } elseif (!$Stop) {
                throw "Port $($app.Port) belongs to another process. Stop the older package from its own folder first."
            }
        }
    }

    if ($Stop) { exit 0 }

    foreach ($app in $apps) {
        if (@(Get-Listener $app.Port).Count -eq 0) {
            $scriptPath = Join-Path $root $app.Script
            $stdout = Join-Path $root "logs\shotflow-$($app.Port).log"
            $stderr = Join-Path $root "logs\shotflow-$($app.Port)-error.log"
            $started += Start-Process -FilePath $node -ArgumentList ('"' + $scriptPath + '"') -WorkingDirectory $root `
                -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
        }
    }

    # Start HongMai Studio FastAPI backend on port 18000
    $hmBackend = Join-Path $root 'apps\hongmai-studio\backend'
    if ((Test-Path $hmBackend) -and @(Get-Listener 18000).Count -eq 0 -and (Test-Path $uv)) {
        $hmOut = Join-Path $root 'logs\hongmai-18000.log'
        $hmErr = Join-Path $root 'logs\hongmai-18000-error.log'
        $started += Start-Process -FilePath $uv -ArgumentList 'run', '--python', '3.12', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '18000' `
            -WorkingDirectory $hmBackend -WindowStyle Hidden -RedirectStandardOutput $hmOut -RedirectStandardError $hmErr -PassThru
    }

    $deadline = (Get-Date).AddSeconds(30)
    do {
        $ready = @($apps | Where-Object {
            try {
                (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$($_.Port)/api/status").StatusCode -eq 200
            } catch { $false }
        })
        if ($ready.Count -eq $apps.Count) { exit 0 }
        if (@($started | Where-Object { $_.HasExited }).Count) { break }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)

    throw 'ShotFlow did not start. Check the logs folder.'
} catch {
    foreach ($child in $started) {
        if (!$child.HasExited) { Stop-Process -Id $child.Id -ErrorAction SilentlyContinue }
    }
    Write-Host $_.Exception.Message
    exit 1
}
