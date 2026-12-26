@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required to run the AnonLink PC Host.
  echo Install Node.js 18+ from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
start "" cmd /c "timeout /t 1 /nobreak >nul & start http://localhost:8787"
node server/server.js
pause
