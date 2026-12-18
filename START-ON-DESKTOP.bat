@echo off
cd /d "%~dp0"
"runtime\node.exe" "restore-local-paths.cjs"
if errorlevel 1 (
  pause
  exit /b 1
)
call START-SHOTFLOW.bat
