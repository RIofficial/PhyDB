@echo off
setlocal
title PhyDB Server 1.0
if not "%~1"=="" if /I not "%~1"=="status" if /I not "%~1"=="start" if /I not "%~1"=="stop" if /I not "%~1"=="version" exit /b 2
"%SystemRoot%\System32\wsl.exe" --cd "%~dp0." --exec /bin/bash ./server.sh %1
set "status=%errorlevel%"
if "%~1"=="" pause
exit /b %status%
