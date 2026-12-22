@echo off
setlocal
cd /d "%~dp0"
set "SNAPSHOT=%LOCALAPPDATA%\CSUCompanion\exports\Suki-24h-history.json"
if not exist "%SNAPSHOT%" (
    echo.
    echo Snapshot file not found:
    echo %SNAPSHOT%
    echo Please export the QQ history snapshot to this path first. No fallback is used.
    pause
    exit /b 1
)
set "PYEXE=%~dp0..\tools\nh-venv\Scripts\python.exe"
if exist "%PYEXE%" (
    "%PYEXE%" main.py --snapshot "%SNAPSHOT%"
) else (
    py -3 main.py --snapshot "%SNAPSHOT%"
)
set "RC=%errorlevel%"
if not "%RC%"=="0" (
    echo.
    echo Snapshot mode failed. Error code: %RC%
    pause
    exit /b %RC%
)
endlocal
