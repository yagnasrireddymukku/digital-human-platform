@echo off
title Mike's digital twin
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Install version 24 or newer from https://nodejs.org
  echo Then double-click START.bat again.
  pause
  exit /b 1
)
node -e "process.exit(parseInt(process.versions.node) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo This computer's Node.js is too old. Install version 24 or newer from https://nodejs.org
  pause
  exit /b 1
)

set "OLLAMA=ollama"
where ollama >nul 2>nul
if errorlevel 1 set "OLLAMA=%LOCALAPPDATA%\Programs\Ollama\ollama.exe"
"%OLLAMA%" list >nul 2>nul
if errorlevel 1 (
  echo Ollama is missing or not open. Install it from https://ollama.com and open it.
  echo Then double-click START.bat again.
  pause
  exit /b 1
)
"%OLLAMA%" show gemma4:e4b >nul 2>nul
if errorlevel 1 (
  echo Downloading the AI model, 6.6 GB. This happens only once.
  "%OLLAMA%" pull gemma4:e4b
  if errorlevel 1 (
    echo The download failed. Check the internet connection and try again.
    pause
    exit /b 1
  )
)

if not exist node_modules\ws call npm install --omit=dev
if not exist .env copy .env.example .env >nul

echo.
echo Starting. Wait for "The local AI is ready" and "The cloned voice is ready",
echo then open http://localhost:3000 in Chrome. This can take a few minutes.
echo To stop, close this window.
echo.
node --env-file-if-exists=.env server/index.ts
pause
