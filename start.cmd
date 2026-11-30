@echo off
setlocal

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or is not in PATH.
  pause
  exit /b 1
)

set "SOURCE_TIMEOUT_MS=8000"

echo Starting Xunjing travel planner...
echo Open http://127.0.0.1:4174/ after the server is ready.
echo.

npm.cmd start

echo.
echo Server stopped.
pause
