@echo off
setlocal
cd /d "%~dp0"
title JS SPEC // GARAGE DRAFT
echo.
echo   ==============================
echo     JS SPEC // GARAGE DRAFT v1.0
echo   ==============================
echo.
set "NODE=node"
where node >nul 2>&1
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE=%ProgramFiles%\nodejs\node.exe"
  ) else (
    echo ERROR: Node.js was not found.
    echo Install Node.js 22 or newer from https://nodejs.org/ then run this again.
    pause
    exit /b 1
  )
)
echo Opening http://127.0.0.1:4185 - leave this window open while you play.
start "" "http://127.0.0.1:4185"
"%NODE%" server.mjs
if errorlevel 1 (
  echo.
  echo Garage stopped with an error. Read the message above.
)
pause
