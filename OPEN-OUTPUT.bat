@echo off
chcp 65001 >nul
if not exist "%~dp0data\voice\成片输出" mkdir "%~dp0data\voice\成片输出"
start "" "%~dp0data\voice\成片输出"
