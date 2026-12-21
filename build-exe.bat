@echo off
title Build Retro Chat Rooms .exe
cd /d "%~dp0"
call npm install
call npm run dist
echo.
echo Done. Your .exe files are in the "dist" folder.
pause
