@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -Command "while($true){Clear-Host;Get-Content progress.txt; $n=(Get-ChildItem -File *.block-*,*.part | Measure-Object Length -Sum).Sum; Write-Host ('Received '+[math]::Round($n/1e6,1)+' / 4710 MB');if(Test-Path install.log){Get-Content install.log -Encoding UTF8 -Tail 4};if(Test-Path results.txt){Get-Content results.txt;break};Start-Sleep 5}"
pause
