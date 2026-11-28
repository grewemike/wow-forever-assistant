@echo off
rem Installs any new dependencies and starts the WoW: Forever assistant.
cd /d "%~dp0"

if not exist ".env.local" (
  echo .env.local is missing. Copy .env.local.example to .env.local and add your keys.
  pause
  exit /b 1
)

rem Quick when nothing has changed; picks up new packages after an update.
echo Checking dependencies...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo npm install failed.
  pause
  exit /b 1
)

echo Starting dev server at http://localhost:3000 ...
call npm run dev
pause
