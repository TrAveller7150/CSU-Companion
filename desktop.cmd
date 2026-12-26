@echo off
setlocal
title CSU Companion
cd /d "%~dp0frontend"
if not exist "dist\index.html" (
  echo [CSU Companion] frontend\dist is missing.
  echo Run "npm ci" and "npm run build" in the frontend folder first.
  echo.
  pause
  exit /b 1
)
set "PYEXE=%~dp0.venv\Scripts\python.exe"
if not exist "%PYEXE%" set "PYEXE=%~dp0..\tools\nh-venv\Scripts\python.exe"
if exist "%PYEXE%" (
  "%PYEXE%" "..\backend\desktop.py"
) else (
  where py >nul 2>nul
  if errorlevel 1 (
    echo [CSU Companion] Python launcher "py -3" was not found.
    echo Install Python 3 with the py launcher and try again.
    echo.
    pause
    exit /b 1
  )
  py -3 "..\backend\desktop.py"
)
if errorlevel 1 (
  echo.
  echo [CSU Companion] The message center stopped with an error.
  pause
)
endlocal
