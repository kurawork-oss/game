@echo off
rem LIVANT ZERO SYSTEM - double-click to start (internet mode: phones can join on mobile data)
rem Checks for a new version on every start and updates automatically (data and media are kept).
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and try again.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\update.ps1"
if not exist node_modules\.livant-installed (
  echo Installing... 1-2 minutes
  call npm install --omit=dev || (pause & exit /b 1)
  type nul > node_modules\.livant-installed
)
start "" cmd /c "timeout /t 5 >nul & start http://localhost:3000/admin & start http://localhost:3000/screen"
call npm run online
pause
