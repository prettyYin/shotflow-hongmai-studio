@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -Command "if(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object {$_.CommandLine -like '*download.cjs*'}){exit 1}"
if errorlevel 1 exit /b 1
"..\..\..\runtime\node.exe" download.cjs
pause
