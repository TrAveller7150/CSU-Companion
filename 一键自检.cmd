@echo off
setlocal
cd /d "%~dp0"
set "PYEXE=%~dp0.venv\Scripts\python.exe"
if not exist "%PYEXE%" set "PYEXE=%~dp0..\tools\nh-venv\Scripts\python.exe"
if not exist "%PYEXE%" set "PYEXE=python"
if exist "%~dp0.deps\notice-hub" set "PYTHONPATH=%~dp0.deps\notice-hub"
"%PYEXE%" -B -m unittest discover -s sources\tests -p test_qq_package.py || goto fail
"%PYEXE%" -B -m unittest discover -s sources\tests -p test_notice_export.py || goto fail
cd backend
"%PYEXE%" -B -m unittest discover -s tests -t . || goto fail
cd ..\frontend
"%PYEXE%" -B -m unittest discover -s tests || goto fail
call npm test || goto fail
call npm run build || goto fail
echo Self-check PASSED.
if /i not "%~1"=="--no-pause" pause
exit /b 0
:fail
echo Self-check FAILED.
if /i not "%~1"=="--no-pause" pause
exit /b 1
