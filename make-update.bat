@echo off
title Make an app update
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
echo.
echo  This makes a signed update that your friends' apps install by themselves.
echo  Before running it: raise "version" in package.json (for example 2.43.0 to 2.44.0).
echo.
if not exist "update-private.pem" (
  echo First time: making your secret signing key...
  node make-update.js keygen
  echo.
  echo  IMPORTANT: update-private.pem stays on THIS computer only. Never share it.
  echo  After this first run, give your friends ONE fresh copy of the app ^(it now contains update-public.pem^).
  echo.
)
if not exist "update-feed.json" (
  echo Type the address friends use to reach your chat, for example http://myname.duckdns.org:3000
  set /p ADDR=Address:
  call node make-update.js feed %ADDR%
  echo.
)
node make-update.js build
echo.
pause
