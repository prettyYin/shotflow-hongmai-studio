@echo off
setlocal EnableExtensions
title ShotFlow Diagnostics
cd /d "%~dp0"
if not exist "logs" mkdir "logs"
set "diagnostics=%~dp0logs\diagnostics.txt"
set "probe=%~dp0logs\speech-check"
set "input=%~dp0runtime\speech-check.wav"
if not "%~1"=="" set "input=%~1"
set "failed=0"

> "%diagnostics%" echo ShotFlow diagnostics %DATE% %TIME%
>> "%diagnostics%" echo === Node and FFmpeg ===
"runtime\node.exe" --version >> "%diagnostics%" 2>&1
if errorlevel 1 set "failed=1"
"runtime\bin\ffmpeg.exe" -version >> "%diagnostics%" 2>&1
if errorlevel 1 set "failed=1"
"runtime\bin\ffprobe.exe" -version >> "%diagnostics%" 2>&1
if errorlevel 1 set "failed=1"

echo Testing offline Chinese speech recognition...
>> "%diagnostics%" echo === Offline Chinese speech recognition ===
if exist "%probe%.txt" del "%probe%.txt"
"runtime\bin\ffmpeg.exe" -nostdin -v error -y -i "%input%" -t 20 -vn -ar 16000 -ac 1 -c:a pcm_s16le "%probe%.wav" >> "%diagnostics%" 2>&1
if errorlevel 1 goto :speech_failed
"runtime\bin\whisper-cli.exe" -m "apps\v3-voice-clone\models\ggml-base.bin" -f "%probe%.wav" -l zh -t 2 -otxt -of "%probe%" >> "%diagnostics%" 2>&1
if errorlevel 1 goto :speech_failed
if not exist "%probe%.txt" goto :speech_failed
for %%F in ("%probe%.txt") do if %%~zF EQU 0 goto :speech_failed
echo [OK] Speech recognition
goto :ocr

:speech_failed
echo [FAILED] Speech recognition. Check the runtime and the model in logs\diagnostics.txt.
set "failed=1"

:ocr
echo Testing offline OCR...
>> "%diagnostics%" echo === Offline OCR ===
"runtime\python\python.exe" -c "import cv2; import numpy as np; from PIL import Image; from rapidocr_onnxruntime import RapidOCR; frame=np.full((160,480,3),255,dtype=np.uint8); cv2.putText(frame,'SHOTFLOW TEST',(20,105),cv2.FONT_HERSHEY_SIMPLEX,1.5,(0,0,0),3); result,_=RapidOCR()(frame); assert result and 'SHOTFLOW' in result[0][1].upper(), result; print('OCR OK:', result[0][1])" >> "%diagnostics%" 2>&1
if errorlevel 1 (
    echo [FAILED] OCR. See logs\diagnostics.txt.
    set "failed=1"
) else (
    echo [OK] OCR
)

if exist "%probe%.wav" del "%probe%.wav"
echo Diagnostics: "%diagnostics%"
if "%failed%"=="1" echo If a Microsoft VC runtime DLL is missing, see README-WINDOWS.txt.
pause
exit /b %failed%
