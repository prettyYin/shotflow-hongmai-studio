@echo off
cd /d "%~dp0"
"..\..\..\runtime\node.exe" offline.cjs
pause
