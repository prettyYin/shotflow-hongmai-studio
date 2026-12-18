@echo off
setlocal
cd /d "%~dp0"
set "SHOTFLOW_REVIEW_ENTRY=1"
call START-SHOTFLOW.bat
exit /b %errorlevel%
