@echo off
rem LIVANT ZERO SYSTEM - double-click to start (internet mode: phones can join on mobile data)
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and try again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing... first time only
  call npm install --omit=dev || (pause & exit /b 1)
)
start "" cmd /c "timeout /t 5 >nul & start http://localhost:3000/admin & start http://localhost:3000/screen"
call npm run online
pause
