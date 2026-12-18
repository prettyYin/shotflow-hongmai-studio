@echo off
setlocal EnableExtensions
title ShotFlow Windows
cd /d "%~dp0"

for %%F in ("runtime\node.exe" "runtime\bin\ffmpeg.exe" "runtime\bin\ffprobe.exe" "runtime\bin\whisper-cli.exe" "runtime\python\python.exe" "apps\v3-voice-clone\models\ggml-base.bin" "apps\v3-voice-clone\server.js" "apps\shotflow-4\server.js" "apps\shotflow-4\studio-v11.js" "SHOTFLOW-SERVICES.ps1") do if not exist %%F goto :missing

if not exist "data\voice" mkdir "data\voice"
if not exist "data\shotflow" mkdir "data\shotflow"
if not exist "logs" mkdir "logs"

set "FFMPEG_BIN=%~dp0runtime\bin\ffmpeg.exe"
set "FFPROBE_BIN=%~dp0runtime\bin\ffprobe.exe"
set "FFMPEG_PATH=%FFMPEG_BIN%"
set "FFPROBE_PATH=%FFPROBE_BIN%"
set "WHISPER_BIN=%~dp0runtime\bin\whisper-cli.exe"
set "WHISPER_MODEL_PATH=%~dp0apps\v3-voice-clone\models\ggml-base.bin"
set "SHOTFLOW_OCR_PYTHON=%~dp0runtime\python\python.exe"
set "SUBTITLE_REMOVAL_PYTHON=%SHOTFLOW_OCR_PYTHON%"
set "SHOTFLOW_DATA_ROOT=%~dp0data\shotflow"
set "VIDEO_FISSION_DATA_DIR=%~dp0data\voice"
set "VIDEO_FISSION_PORT=3250"
set "VIDEO_FISSION_HOST=127.0.0.1"
set "PORT=3260"
set "JINGCE_PORT=3260"
set "PYTHONUTF8=1"

echo Starting ShotFlow...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0SHOTFLOW-SERVICES.ps1"
if errorlevel 1 goto :failed

if "%SHOTFLOW_REVIEW_ENTRY%"=="1" (
  start "" "http://127.0.0.1:3260/content-review-lite.html"
) else (
  start "" "http://127.0.0.1:3250/?view=composer"
)
exit /b 0

:missing
echo The package is incomplete. Extract the whole ZIP to a local folder before running ShotFlow.
pause
exit /b 2

:failed
echo Startup failed. See logs or run CHECK-SHOTFLOW.bat.
pause
exit /b 1
