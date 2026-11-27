@echo off
setlocal

REM ================================================================
REM  Videohub Emulator launcher
REM  Change the ports here if something else on your PC uses them.
REM ================================================================

REM  TCP port for the Videohub Ethernet Protocol (real Videohubs use 9990)
set API_PORT=1111

REM  Port for the web interface, REST API and API docs
set WEB_PORT=1110

REM  0.0.0.0 = reachable from other computers, 127.0.0.1 = this PC only
set HOST=127.0.0.1

REM  Open the web interface in your browser on start (1 = yes, 0 = no)
set OPEN_BROWSER=1

REM ================================================================
REM  You can also override the ports from the command line:
REM      start.bat 9991 8081
REM ================================================================

if not "%~1"=="" set API_PORT=%~1
if not "%~2"=="" set WEB_PORT=%~2

cd /d "%~dp0"
title Videohub Emulator - API %API_PORT% / Web %WEB_PORT%

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js was not found on this computer.
  echo   Install the LTS version from https://nodejs.org and run start.bat again.
  echo.
  pause
  exit /b 1
)

set OPEN_FLAG=
if "%OPEN_BROWSER%"=="1" set OPEN_FLAG=--open

node server.js --api-port %API_PORT% --web-port %WEB_PORT% --host %HOST% %OPEN_FLAG%

if errorlevel 1 (
  echo.
  echo   The emulator stopped with an error ^(see above^).
  pause
)
endlocal
