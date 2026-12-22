@echo off
setlocal
cd /d "%~dp0"
set "PYEXE=%~dp0..\tools\nh-venv\Scripts\python.exe"
if exist "%PYEXE%" (
    "%PYEXE%" main.py
) else (
    py -3 main.py
)
set "RC=%errorlevel%"
if not "%RC%"=="0" (
    echo.
    echo Failed to start. Error code: %RC%
    pause
    exit /b %RC%
)
endlocal
