@echo off
title Retro Chat Rooms
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo First run: installing the app. This takes a minute or two...
  call npm install
  if errorlevel 1 (
    echo Install failed. Check your internet connection and run this again.
    pause
    exit /b 1
  )
)
REM Optional: remove REM on the next line and set your own admin key
REM set ADMIN_KEY=changeme
start "" "node_modules\electron\dist\electron.exe" .
