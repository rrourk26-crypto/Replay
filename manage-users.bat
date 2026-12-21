@echo off
title Retro Chat Rooms - accounts
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
node manage-users.js %*
echo.
pause
