@echo off
title Retro Chat Rooms - server only
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0])<22 ? 1 : 0)" >nul 2>nul
if errorlevel 1 (
  echo Accounts need Node.js 22 or newer. Update it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
if not exist node_modules\ws (
  call npm install
)
REM Optional: remove REM on the next line and set your own admin key
REM set ADMIN_KEY=changeme
echo Chat server only (no window). People join in a browser or in the app. Close this window to stop.
node server.js
pause
