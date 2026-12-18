@echo off
setlocal
cd /d "%~dp0"
title ShotFlow Windows Setup
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-bootstrap.ps1"
if errorlevel 1 goto failed
start "" "http://127.0.0.1:18080"
echo.
echo ShotFlow started: http://127.0.0.1:18080
pause
exit /b 0
:failed
echo.
echo Setup or startup failed. Keep this window and send the first red error to the maintainer.
pause
exit /b 1
