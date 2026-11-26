@echo off
rem Installs dependencies (first run only) and starts the WoW: Forever assistant.
cd /d "%~dp0"

if not exist ".env.local" (
  echo .env.local is missing. Copy it from ..\wow-assistant first.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

echo Starting dev server at http://localhost:3000 ...
call npm run dev
pause
