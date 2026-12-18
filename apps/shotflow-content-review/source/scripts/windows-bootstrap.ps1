$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Local = Join-Path $Root '.local'
$Downloads = Join-Path $Local 'downloads'
$Tools = Join-Path $Local 'tools'
$Toolchains = Join-Path $Local 'toolchains'
New-Item -ItemType Directory -Force $Downloads,$Tools,$Toolchains | Out-Null

function Step([string]$Text) { Write-Host "`n== $Text ==" -ForegroundColor Cyan }
function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path','Machine')
  $user = [Environment]::GetEnvironmentVariable('Path','User')
  $env:Path = "$machine;$user"
}
function Find-Executable([string]$Name,[string[]]$Patterns) {
  foreach($pattern in $Patterns){
    $found = Get-ChildItem $pattern -File -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if($found){ return $found.FullName }
  }
  $command = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
  if($command -and $command.Source -notmatch '[\\/]WindowsApps[\\/]'){ return $command.Source }
  return $null
}
function Install-Winget([string]$Id,[string]$Label,[string]$Version='') {
  Step "准备 $Label"
  $arguments=@('install','--id',$Id,'--exact','--silent','--accept-package-agreements','--accept-source-agreements','--disable-interactivity')
  if($Version){$arguments += @('--version',$Version)}
  & winget @arguments
  if($LASTEXITCODE -ne 0){ throw "$Label 安装失败（winget: $Id）。请检查网络或公司软件安装策略。" }
  Refresh-Path
}
function Download-Checked([string]$Url,[string]$Target,[string]$Sha256) {
  $algorithm = if($Sha256.Length -eq 128){ 'SHA512' } else { 'SHA256' }
  if(Test-Path $Target){
    $existing = (Get-FileHash -LiteralPath $Target -Algorithm $algorithm).Hash
    if($existing -eq $Sha256){ Write-Host "使用已校验缓存：$Target"; return }
    Remove-Item -LiteralPath $Target -Force
  }
  Invoke-WebRequest -Uri $Url -OutFile $Target -UseBasicParsing
  $actual = (Get-FileHash -LiteralPath $Target -Algorithm $algorithm).Hash
  if($actual -ne $Sha256){ Remove-Item -LiteralPath $Target -Force; throw "下载文件校验失败：$Target" }
}
function Random-Secret([int]$Length=28) {
  $alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#%_-'
  $bytes = New-Object byte[] $Length
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $alphabet[$_ % $alphabet.Length] })
}

if(-not [Environment]::Is64BitOperatingSystem){ throw '只支持 64 位 Windows 10/11。' }
if(-not (Get-Command winget -ErrorAction SilentlyContinue)){ throw '未找到 Windows App Installer/winget。请先从 Microsoft Store 更新“应用安装程序”。' }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Refresh-Path
$python = Find-Executable 'python.exe' @("$env:LocalAppData\Programs\Python\Python313\python.exe")
if($python -and -not ((& $python --version 2>&1 | Out-String) -match 'Python 3\.13\.')){$python=$null}
if(-not $python){ Install-Winget 'Python.Python.3.13' 'Python 3.13'; $python = Find-Executable 'python.exe' @("$env:LocalAppData\Programs\Python\Python313\python.exe") }
$java = Find-Executable 'java.exe' @("$env:ProgramFiles\Microsoft\jdk-17*\bin\java.exe","$env:ProgramFiles\Eclipse Adoptium\jdk-17*\bin\java.exe")
if($java -and -not ((& $java -version 2>&1 | Out-String) -match 'version "17\.')){$java=$null}
if(-not $java){ Install-Winget 'Microsoft.OpenJDK.17' 'Microsoft OpenJDK 17'; $java = Find-Executable 'java.exe' @("$env:ProgramFiles\Microsoft\jdk-17*\bin\java.exe","$env:ProgramFiles\Eclipse Adoptium\jdk-17*\bin\java.exe") }
$mavenVersion = '3.9.16'
$mavenHome = Join-Path $Toolchains "apache-maven-$mavenVersion"
$maven = Find-Executable 'mvn.cmd' @((Join-Path $mavenHome 'bin\mvn.cmd'),"$env:ProgramFiles\Apache\Maven\*\bin\mvn.cmd","$env:ProgramFiles\Maven\*\bin\mvn.cmd")
if($maven -and -not ((& $maven -version 2>&1 | Out-String) -match 'Apache Maven 3\.9\.')){$maven=$null}
if(-not $maven){
  Step "准备 Maven $mavenVersion"
  $mavenZip = Join-Path $Downloads "apache-maven-$mavenVersion-bin.zip"
  $mavenHash = 'ED41650D42485CFC243FAD22158CAF9CBB5DC408CE7A09DDB94DD42A019DE929CA43065BFA450612CF12BF78B5CAFA3884B96C090DE326FF590448C933454AF3'
  $bundledMaven = Join-Path $Root "vendor\apache-maven-$mavenVersion-bin.zip"
  if(Test-Path $bundledMaven){
    $bundledHash = (Get-FileHash -LiteralPath $bundledMaven -Algorithm SHA512).Hash
    if($bundledHash -ne $mavenHash){ throw '包内 Maven 文件校验失败，请重新下载完整修复包。' }
    Copy-Item -LiteralPath $bundledMaven -Destination $mavenZip -Force
    Write-Host '使用包内已校验 Maven，无需联网下载。' -ForegroundColor Green
  } else {
    try {
      Download-Checked "https://downloads.apache.org/maven/maven-3/$mavenVersion/binaries/apache-maven-$mavenVersion-bin.zip" $mavenZip $mavenHash
    } catch {
      Write-Host 'Apache 主下载站暂不可用，切换到官方归档站。' -ForegroundColor Yellow
      Download-Checked "https://archive.apache.org/dist/maven/maven-3/$mavenVersion/binaries/apache-maven-$mavenVersion-bin.zip" $mavenZip $mavenHash
    }
  }
  if(Test-Path $mavenHome){ Remove-Item $mavenHome -Recurse -Force }
  Expand-Archive -LiteralPath $mavenZip -DestinationPath $Toolchains -Force
  $maven = Join-Path $mavenHome 'bin\mvn.cmd'
  if(-not (Test-Path $maven)){ throw "Maven $mavenVersion 解压后未找到 mvn.cmd。" }
}
$node = Find-Executable 'node.exe' @("$env:ProgramFiles\nodejs\node.exe")
if(-not $node -or -not ((& $node --version) -match '^v22\.')){ Install-Winget 'OpenJS.NodeJS.22' 'Node.js 22'; $node = Find-Executable 'node.exe' @("$env:ProgramFiles\nodejs\node.exe") }
$npm = Join-Path (Split-Path $node) 'npm.cmd'
$mysqld = Find-Executable 'mysqld.exe' @("$env:ProgramFiles\MySQL\MySQL Server 8.4\bin\mysqld.exe")
$mysql = Find-Executable 'mysql.exe' @("$env:ProgramFiles\MySQL\MySQL Server 8.4\bin\mysql.exe")
if(-not $mysqld -or -not $mysql){
  $versions = (& winget show --id Oracle.MySQL --exact --versions --accept-source-agreements 2>$null | Out-String)
  $mysql84 = ([regex]::Matches($versions,'(?m)^\s*(8\.4\.\d+)\s*$') | ForEach-Object {$_.Groups[1].Value} | Sort-Object {[version]$_} -Descending | Select-Object -First 1)
  if(-not $mysql84){throw 'winget源中没有找到MySQL 8.4，请让IT提供MySQL 8.4免安装版。'}
  Install-Winget 'Oracle.MySQL' 'MySQL 8.4' $mysql84
  $mysqld = Find-Executable 'mysqld.exe' @("$env:ProgramFiles\MySQL\MySQL Server 8.4\bin\mysqld.exe")
  $mysql = Find-Executable 'mysql.exe' @("$env:ProgramFiles\MySQL\MySQL Server 8.4\bin\mysql.exe")
}
foreach($pair in @(@('Python',$python),@('Java',$java),@('Maven',$maven),@('Node',$node),@('npm',$npm),@('MySQL',$mysql),@('MySQL Server',$mysqld))){ if(-not $pair[1] -or -not (Test-Path $pair[1])){ throw "$($pair[0]) 准备后仍未找到。" } }

Step '下载并校验视频处理组件'
$ffZip = Join-Path $Downloads 'ffmpeg-9.1-essentials_build.zip'
Download-Checked 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip' $ffZip 'B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD'
$ffPackage = Join-Path $Tools 'ffmpeg\package'
if(-not (Test-Path (Join-Path $ffPackage 'ffmpeg-9.1-essentials_build\bin\ffmpeg.exe'))){ New-Item -ItemType Directory -Force $ffPackage | Out-Null; Expand-Archive -LiteralPath $ffZip -DestinationPath $ffPackage -Force }

$whisperZip = Join-Path $Downloads 'whisper-bin-x64.zip'
Download-Checked 'https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip' $whisperZip '6BA69E3482D7826214F90A6A9C84CA07782AEC1E1D0C6A7C30C994FD5D816CCB'
$whisperRoot = Join-Path $Tools 'whisper.cpp'
if(-not (Test-Path (Join-Path $whisperRoot 'whisper-cli.exe'))){
  $temp = Join-Path $Local 'whisper-extract'; Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue; Expand-Archive $whisperZip $temp -Force
  $exe = Get-ChildItem $temp -Recurse -Filter whisper-cli.exe | Select-Object -First 1
  if(-not $exe){ throw 'Whisper压缩包中没有找到 whisper-cli.exe。' }
  New-Item -ItemType Directory -Force $whisperRoot | Out-Null
  Copy-Item (Join-Path $exe.Directory.FullName '*') $whisperRoot -Recurse -Force
  Remove-Item $temp -Recurse -Force
}
$modelDir = Join-Path $whisperRoot 'models'; New-Item -ItemType Directory -Force $modelDir | Out-Null
Download-Checked 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin?download=true' (Join-Path $modelDir 'ggml-small-q5_1.bin') 'AE85E4A935D7A567BD102FE55AFC16BB595BDB618E11B2FC7591BC08120411BB'

Step '准备本机OCR环境'
$ocrVenv = Join-Path $Toolchains 'ocr'
$ocrPython = Join-Path $ocrVenv 'Scripts\python.exe'
if(-not (Test-Path $ocrPython)){ & $python -m venv $ocrVenv }
& $ocrPython -m pip install --disable-pip-version-check --upgrade pip
& $ocrPython -m pip install --disable-pip-version-check 'rapidocr==3.10.0' 'onnxruntime==1.32.0' 'opencv-python-headless'
if($LASTEXITCODE -ne 0){ throw 'RapidOCR运行环境安装失败。' }
$ocrRoot = Join-Path $Tools 'rapidocr'; New-Item -ItemType Directory -Force $ocrRoot | Out-Null
Copy-Item (Join-Path $Root 'workers\rapidocr-worker.py') (Join-Path $ocrRoot 'worker.py') -Force
& $ocrPython -c "from rapidocr import RapidOCR; RapidOCR(); print('RapidOCR ready')"
if($LASTEXITCODE -ne 0){ throw 'RapidOCR模型初始化失败。' }

Step '生成本机私有配置'
$envFile = Join-Path $Root '.env'
if(-not (Test-Path $envFile)){
  $adminPassword = Random-Secret
  $demoPassword = Random-Secret
  $content = @"
COMPOSE_PROJECT_NAME=shotflow_local
MYSQL_DATABASE=shotflow
MYSQL_USER=shotflow_app
MYSQL_ROOT_PASSWORD=$(Random-Secret)
MYSQL_PASSWORD=$(Random-Secret)
APP_ADMIN_USERNAME=shotflow_admin
APP_ADMIN_PASSWORD=$adminPassword
APP_DEMO_USERNAME=shotflow_demo
APP_DEMO_PASSWORD=$demoPassword
APP_REGISTRATION_ENABLED=false
APP_COOKIE_SECURE=false
APP_PORT=18080
LOCAL_BACKEND_PORT=18081
LOCAL_MYSQL_PORT=13316
DB_INIT_MODE=always
MYSQL_CPUS=1.0
MYSQL_MEMORY=768m
BACKEND_CPUS=1.0
BACKEND_MEMORY=768m
FRONTEND_CPUS=0.5
FRONTEND_MEMORY=128m
"@
  [IO.File]::WriteAllText($envFile,$content,(New-Object Text.UTF8Encoding($false)))
  $login = "镜策 ShotFlow 本机登录信息`r`n地址：http://127.0.0.1:18080`r`n管理员：shotflow_admin`r`n密码：$adminPassword`r`n"
  $loginFile = Join-Path $Root '本机登录信息.txt'
  [IO.File]::WriteAllText($loginFile,$login,(New-Object Text.UTF8Encoding($false)))
  & icacls $envFile /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
  & icacls $loginFile /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
}

$toolchain = [ordered]@{python=$python;java=$java;maven=$maven;node=$node;mysql=$mysql;mysqld=$mysqld;npm=$npm}
$toolchainJson = $toolchain | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $Local 'toolchain.json'),$toolchainJson,(New-Object Text.UTF8Encoding($false)))

Step '构建并验证应用'
$env:SHOTFLOW_ALLOW_ONLINE_BUILD='1'
& $python (Join-Path $Root 'local.py') build
if($LASTEXITCODE -ne 0){ throw '应用构建或自动测试失败，未启动。' }

Step '启动镜策 ShotFlow'
& $python (Join-Path $Root 'local.py') start
if($LASTEXITCODE -ne 0){ throw '应用启动失败，请双击“查看运行诊断.bat”。' }
Write-Host "`n启动成功：http://127.0.0.1:18080" -ForegroundColor Green
Write-Host '说明：视频检测、OCR、跳剪、遮罩与字幕修复已准备；MeloTTS模型未随轻量包分发，替代配音入口会保持禁用。'
