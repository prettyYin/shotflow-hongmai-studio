param([ValidateSet('FFmpeg','Whisper','WhisperModel','RapidOCR')][string]$Component, [string]$Destination)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
if(-not $Destination){$Destination=Join-Path $root '.local\downloads'}
New-Item -ItemType Directory -Force $Destination | Out-Null
$items=@{
 FFmpeg=@{Url='https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip';Sha256='B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD';Name='ffmpeg-9.1-essentials_build.zip'}
 Whisper=@{Url='https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip';Sha256='6BA69E3482D7826214F90A6A9C84CA07782AEC1E1D0C6A7C30C994FD5D816CCB';Name='whisper-bin-x64.zip'}
 WhisperModel=@{Url='https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin?download=true';Sha256='AE85E4A935D7A567BD102FE55AFC16BB595BDB618E11B2FC7591BC08120411BB';Name='ggml-small-q5_1.bin'}
}
if($Component -eq 'RapidOCR'){
 $lock=Join-Path $root 'locks\requirements-rapidocr.lock.txt'
 $python=$env:COMPANY_TOOL_PYTHON
 if(-not $python){$python=(Get-Command python.exe -ErrorAction Stop).Source}
 & $python -m pip download --require-hashes -r $lock -d $Destination --no-deps
 if($LASTEXITCODE -ne 0){throw 'RapidOCR wheel download failed or hash verification failed.'}
 Write-Output 'RapidOCR wheels downloaded and hash-checked against the lock. OCR model weights need separate IT approval and an explicit model checksum.'
 exit 0
}
$item=$items[$Component]; $target=Join-Path $Destination $item.Name
Invoke-WebRequest -Uri $item.Url -OutFile $target
$actual=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
if($actual -ne $item.Sha256){Remove-Item -LiteralPath $target -Force; throw 'Downloaded component SHA256 mismatch; file removed.'}
Write-Output "$Component downloaded and SHA256 verified. No extraction or installation was performed."
