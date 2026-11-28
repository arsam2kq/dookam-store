@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 or newer is required. Install it from https://nodejs.org
  pause
  exit /b 1
)
echo Starting Dookam store on http://localhost:3000
echo Press Ctrl+C to stop.
set OPEN_BROWSER=1
node server.js
pause
