@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
if not defined SHOTFLOW_QC_ACCESS_TOKEN (
 echo 未检测到授权。请由公司授权程序为本进程提供短期令牌，无需输入密码。
 pause
 exit /b 1
)
"..\..\runtime\python\python.exe" -B qc-check.py
pause
