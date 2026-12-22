@echo off
setlocal
cd /d "%~dp0"
set "PYEXE=%~dp0..\tools\nh-venv\Scripts\python.exe"
if exist "%PYEXE%" (
    "%PYEXE%" -m unittest discover -s tests -v
) else (
    py -3 -m unittest discover -s tests -v
)
set "RC=%errorlevel%"
echo.
if "%RC%"=="0" (
    echo Self-check PASSED.
) else (
    echo Self-check FAILED. Error code: %RC%
)
pause
exit /b %RC%
