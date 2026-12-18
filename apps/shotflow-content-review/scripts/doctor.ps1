# Read-only prerequisites check. Uses Windows PowerShell 5.1+ or PowerShell 7.
# Does not install software, start Docker, enable WSL or accept agreements.
param([ValidateSet('native', 'container')][string] $Mode = 'native')
$ErrorActionPreference = 'Stop'

function Invoke-BoundedProbe {
    param([string] $FilePath, [string[]] $Arguments)
    $outFile = [System.IO.Path]::GetTempFileName()
    $errFile = [System.IO.Path]::GetTempFileName()
    $process = $null
    try {
        if ($FilePath -match '\.(cmd|bat)$') {
            # Maven on Windows is a command script, not a PE executable.
            $Arguments = @('/d', '/s', '/c', ('""' + $FilePath + '" ' + ($Arguments -join ' ') + '"'))
            $FilePath = $env:ComSpec
        }
        $process = Start-Process -FilePath $FilePath -ArgumentList $Arguments -NoNewWindow -PassThru `
            -RedirectStandardOutput $outFile -RedirectStandardError $errFile
        if (-not $process.WaitForExit(5000)) {
            $process.Kill()
            $process.WaitForExit()
            return @{ Success = $false; Output = ''; TimedOut = $true }
        }
        $process.Refresh()
        return @{ Success = ($process.ExitCode -eq 0); Output = ([System.IO.File]::ReadAllText($outFile) + [System.IO.File]::ReadAllText($errFile)).Trim(); TimedOut = $false }
    } catch {
        return @{ Success = $false; Output = ''; TimedOut = $false }
    } finally {
        if ($null -ne $process) { $process.Dispose() }
        Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
    }
}

function Find-Executable {
    param([string] $Name)
    $skipPythonAlias = $Name -match '^(python3?|py)\.exe$'
    $command = Get-Command $Name -CommandType Application -All -ErrorAction SilentlyContinue |
        Where-Object { -not $skipPythonAlias -or $_.Source -notmatch '[\\/]Microsoft[\\/]WindowsApps[\\/]' } | Select-Object -First 1
    if ($null -eq $command) { return $null }
    # Store execution aliases may launch the Store rather than a Python runtime.
    return $command.Source
}

Write-Output 'OS=Windows'
Write-Output ('MODE=' + $Mode)
Write-Output ('ARCH=' + $env:PROCESSOR_ARCHITECTURE)
$pythonStatus = 'missing'
$pythonPath = ''
$pythonVersion = ''
$pythonLauncherArgs = ''
$pythonCandidates = @(
    @{ Name = $env:COMPANY_TOOL_PYTHON; Arguments = @('--version'); Launcher = '' },
    @{ Name = 'py.exe'; Arguments = @('-3', '--version'); Launcher = '-3' },
    @{ Name = 'python.exe'; Arguments = @('--version'); Launcher = '' },
    @{ Name = 'python3.exe'; Arguments = @('--version'); Launcher = '' }
)
$pythonPatterns = @()
if ($env:LOCALAPPDATA) { $pythonPatterns += (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python3*\python.exe') }
if ($env:ProgramFiles) { $pythonPatterns += (Join-Path $env:ProgramFiles 'Python3*\python.exe') }
foreach ($pattern in $pythonPatterns) {
    foreach ($item in @(Get-Item -Path $pattern -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer })) {
        $pythonCandidates += @{ Name = $item.FullName; Arguments = @('--version'); Launcher = '' }
    }
}
if ($env:COMPANY_TOOL_PYTHON) { $pythonCandidates = @($pythonCandidates[0]) }
foreach ($candidate in $pythonCandidates) {
    if (-not $candidate.Name) { continue }
    $path = Find-Executable $candidate.Name
    if (-not $path) { continue }
    $probe = Invoke-BoundedProbe -FilePath $path -Arguments $candidate.Arguments
    if ($probe.Success -and $probe.Output -match '^Python (\d+)\.(\d+)(?:\.[^\s]+)?$') {
        $major = [int]$Matches[1]
        $minor = [int]$Matches[2]
        $pythonStatus = 'too_old'
        $pythonPath = $path
        $pythonVersion = $probe.Output.Substring(7)
        $pythonLauncherArgs = $candidate.Launcher
        if (($major -gt 3) -or (($major -eq 3) -and ($minor -ge 9))) {
            $pythonStatus = 'ready'
            break
        }
    }
}
Write-Output ('PYTHON=' + $pythonStatus)
Write-Output ('PYTHON_PATH=' + $pythonPath)
Write-Output ('PYTHON_LAUNCHER_ARGS=' + $pythonLauncherArgs)
Write-Output ('PYTHON_VERSION=' + $pythonVersion)

$managers = @()
foreach ($manager in @('winget.exe', 'choco.exe')) {
    if (Find-Executable $manager) { $managers += $manager.Replace('.exe', '') }
}
Write-Output ('PACKAGE_MANAGERS=' + $(if ($managers.Count) { $managers -join ',' } else { 'none' }))

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
Write-Output ('IS_ADMIN=' + $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator).ToString().ToLowerInvariant())
Write-Output ('WSL_CLI=' + $(if (Find-Executable 'wsl.exe') { 'present' } else { 'missing' }))
Write-Output 'VIRTUALIZATION=not_checked'

function Get-NativeCandidates {
    param([string] $Tool, [string] $Override)
    if ($Override) {
        # Explicit overrides are authoritative; unsupported versions must fail.
        return @($Override)
    }
    $paths = @()
    $names = switch ($Tool) {
        'MAVEN' { @('mvn.cmd', 'mvn.exe') }
        default { @($Tool.ToLowerInvariant() + '.exe') }
    }
    foreach ($name in $names) {
        $found = Find-Executable $name
        if ($found) { $paths += $found }
    }
    $patterns = @()
    switch ($Tool) {
        'JAVA' {
            if ($env:JAVA_HOME) { $patterns += (Join-Path $env:JAVA_HOME 'bin\java.exe') }
            if ($env:ProgramFiles) {
                $patterns += (Join-Path $env:ProgramFiles 'Eclipse Adoptium\jdk-17*\bin\java.exe')
                $patterns += (Join-Path $env:ProgramFiles 'Java\jdk-17*\bin\java.exe')
                $patterns += (Join-Path $env:ProgramFiles 'Microsoft\jdk-17*\bin\java.exe')
            }
        }
        'MAVEN' {
            foreach ($prefix in @($env:MAVEN_HOME, $env:M2_HOME)) {
                if ($prefix) { $patterns += (Join-Path $prefix 'bin\mvn.cmd') }
            }
            if ($env:ProgramFiles) { $patterns += (Join-Path $env:ProgramFiles 'Apache\apache-maven-3.9*\bin\mvn.cmd') }
        }
        'NODE' {
            if ($env:ProgramFiles) { $patterns += (Join-Path $env:ProgramFiles 'nodejs\node.exe') }
        }
        { $_ -in @('MYSQL', 'MYSQLD') } {
            if ($env:ProgramFiles) {
                $patterns += (Join-Path $env:ProgramFiles ('MySQL\MySQL Server 8.4\bin\' + $Tool.ToLowerInvariant() + '.exe'))
            }
        }
    }
    foreach ($pattern in $patterns) {
        $paths += @(Get-Item -Path $pattern -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer } | ForEach-Object { $_.FullName })
    }
    return @($paths | Select-Object -Unique)
}

function Test-NativeTool {
    param([string] $Tool)
    $override = [Environment]::GetEnvironmentVariable('COMPANY_TOOL_' + $Tool)
    $status = 'missing'
    $path = ''
    $version = ''
    foreach ($candidate in @(Get-NativeCandidates -Tool $Tool -Override $override)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        $status = 'unusable'
        $path = $candidate
        $flag = switch ($Tool) { 'JAVA' { '-version' } 'MAVEN' { '-v' } default { '--version' } }
        $probe = Invoke-BoundedProbe -FilePath $path -Arguments @($flag)
        if (-not $probe.Success) { continue }
        $pattern = switch ($Tool) {
            'JAVA' { '(?m)^(?:openjdk|java) version "(\d+)\.(\d+)(?:\.[^"\s]+)?"' }
            'MAVEN' { '^Apache Maven (\d+)\.(\d+)(?:\.[0-9]+)?' }
            'NODE' { '^v(\d+)\.(\d+)(?:\.[0-9]+)?$' }
            default { '\bVer (\d+)\.(\d+)(?:\.[0-9]+)?' }
        }
        $versionMatch = [regex]::Match($probe.Output, $pattern)
        if ($probe.Output -match 'MariaDB|mariadb' -or -not $versionMatch.Success) { continue }
        $major = [int]$versionMatch.Groups[1].Value
        $minor = [int]$versionMatch.Groups[2].Value
        # Only return parsed numeric versions, never raw command output.
        $numeric = [regex]::Match($versionMatch.Value, '\d+\.\d+(?:\.[0-9]+)?')
        $version = $numeric.Value
        $status = 'unsupported'
        $supported = switch ($Tool) {
            'JAVA' { $major -eq 17 }
            'MAVEN' { $major -eq 3 -and $minor -eq 9 }
            'NODE' { $major -eq 22 -and $minor -ge 12 }
            default { $major -eq 8 -and $minor -eq 4 }
        }
        if ($supported) { $status = 'ready'; break }
    }
    Write-Output ($Tool + '=' + $status)
    Write-Output ($Tool + '_PATH=' + $path)
    Write-Output ($Tool + '_VERSION=' + $version)
    $commandName = if ($Tool -eq 'MAVEN') { 'mvn.cmd' } else { $Tool.ToLowerInvariant() + '.exe' }
    $onPath = $path -and $path -eq (Find-Executable $commandName)
    Write-Output ($Tool + '_ON_PATH=' + ([bool]$onPath).ToString().ToLowerInvariant())
    # Keep the boolean separate from output lines so callers cannot treat text as true.
    $script:LastNativeReady = ($status -eq 'ready')
}

if ($Mode -eq 'native') {
    $nativeReady = $true
    foreach ($tool in @('JAVA', 'MAVEN', 'NODE', 'MYSQL', 'MYSQLD')) {
        Test-NativeTool -Tool $tool
        if (-not $script:LastNativeReady) { $nativeReady = $false }
    }
    if ($pythonStatus -eq 'ready' -and $nativeReady) {
        Write-Output 'READY=true'
        Write-Output 'RESULT=ready'
        exit 0
    }
    Write-Output 'READY=false'
    Write-Output 'RESULT=needs_setup'
    exit 2
}

$dockerPath = Find-Executable 'docker.exe'
if (-not $dockerPath -and $env:ProgramFiles) {
    $candidate = Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $dockerPath = $candidate }
}
$dockerStatus = 'missing'
$composeStatus = 'missing'
$daemonStatus = 'not_checked'
$dockerTarget = 'unknown'
if ($dockerPath) {
    $probe = Invoke-BoundedProbe -FilePath $dockerPath -Arguments @('--version')
    if ($probe.Success) { $dockerStatus = 'ready' } else { $dockerStatus = 'unusable' }
    if ($dockerStatus -eq 'ready') {
        $endpoint = ''
        if ($env:DOCKER_CONTEXT) {
            $probe = Invoke-BoundedProbe -FilePath $dockerPath -Arguments @('context', 'inspect', ('"' + $env:DOCKER_CONTEXT.Replace('"', '') + '"'), '--format', '{{.Endpoints.docker.Host}}')
            if ($probe.Success) { $endpoint = $probe.Output }
        } elseif ($env:DOCKER_HOST) {
            $endpoint = $env:DOCKER_HOST
        } else {
            $probe = Invoke-BoundedProbe -FilePath $dockerPath -Arguments @('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
            if ($probe.Success) { $endpoint = $probe.Output }
        }
        # Endpoint content is deliberately never emitted.
        if ($endpoint -match '^unix:///' -or $endpoint -match '^npipe:////(\.|localhost)/pipe/' -or $endpoint -match '^tcp://(127\.0\.0\.1|localhost|\[::1\]):') {
            $dockerTarget = 'local'
        } elseif ($endpoint -match '^(ssh|tcp|http|https|npipe)://') {
            $dockerTarget = 'remote'
        }
        $probe = Invoke-BoundedProbe -FilePath $dockerPath -Arguments @('compose', 'version', '--short')
        if ($probe.Success) {
            $composeStatus = 'unsupported'
            if ($probe.Output -match '^v?(\d+)\.' -and [int]$Matches[1] -ge 2) { $composeStatus = 'ready' }
        }
        $probe = Invoke-BoundedProbe -FilePath $dockerPath -Arguments @('info', '--format', '{{.ServerVersion}}')
        if ($probe.Success) { $daemonStatus = 'ready' } else { $daemonStatus = 'unreachable' }
    }
}
Write-Output ('DOCKER=' + $dockerStatus)
Write-Output ('DOCKER_PATH=' + $dockerPath)
Write-Output ('COMPOSE=' + $composeStatus)
Write-Output ('DOCKER_DAEMON=' + $daemonStatus)
Write-Output ('DOCKER_TARGET=' + $dockerTarget)
if (($pythonStatus -eq 'ready') -and ($dockerStatus -eq 'ready') -and ($composeStatus -eq 'ready') -and ($daemonStatus -eq 'ready') -and ($dockerTarget -eq 'local')) {
    Write-Output 'READY=true'
    Write-Output 'RESULT=ready'
    exit 0
}
Write-Output 'READY=false'
Write-Output 'RESULT=needs_setup'
exit 2
