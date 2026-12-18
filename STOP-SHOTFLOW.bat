@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0SHOTFLOW-SERVICES.ps1" -Stop
if errorlevel 1 pause
