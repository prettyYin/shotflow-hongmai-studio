@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -Command "$p=Get-Process -Id ([int](Get-Content server.pid)); if ($p.Path -and $p.Path.StartsWith((Resolve-Path cpu).Path+'\') -and $p.ProcessName -eq 'llama-server'){Stop-Process -Id $p.Id}"
