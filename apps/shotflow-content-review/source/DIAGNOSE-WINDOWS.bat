@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-doctor.ps1"
set "RESULT=%errorlevel%"
pause
exit /b %RESULT%
