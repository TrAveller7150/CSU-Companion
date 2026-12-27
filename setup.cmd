@echo off
setlocal
cd /d "%~dp0"
echo CSU Companion - first-time installation and rebuild
echo For daily use, open CSU Companion.exe instead.
tasklist /FI "IMAGENAME eq CSU Companion.exe" /NH | findstr /I /L /C:"CSU Companion.exe" >nul
if not errorlevel 1 (
  echo Exit CSU Companion from the system tray before rebuilding.
  exit /b 1
)
for %%T in (git uv node npm.cmd) do (
  where %%T >nul 2>nul || (echo Missing %%T. See README.md. & exit /b 1)
)
if not exist ".venv\Scripts\python.exe" (
  uv venv --python 3.13 .venv || exit /b 1
)
uv pip install --python .venv\Scripts\python.exe -r frontend\requirements.txt || exit /b 1
set "NH=.deps\notice-hub"
set "REV=011bd9c8347327e5d98d2f4d4d2636cb445abf9a"
if not exist "%NH%\.git" (
  git clone --filter=blob:none --no-checkout https://github.com/ExpertKT/notice-hub.git "%NH%" || exit /b 1
  git -C "%NH%" checkout --detach %REV% || exit /b 1
)
set "ACTUAL="
for /f %%H in ('git -C "%NH%" rev-parse HEAD') do set "ACTUAL=%%H"
if not "%ACTUAL%"=="%REV%" (
  echo Unexpected Notice Hub revision. Check .deps\notice-hub and README.md.
  exit /b 1
)
> ".venv\Lib\site-packages\csu_noticehub.pth" echo ..\..\..\.deps\notice-hub
.venv\Scripts\python.exe -B -c "from sources.notice_export import Batch; from sources.qq_package import validate_package; import xlrd, rapidocr_onnxruntime, playwright" || exit /b 1
call npm.cmd ci --prefix frontend --no-fund --no-audit || exit /b 1
call npm.cmd run build --prefix frontend || exit /b 1
call backend\windows\build.cmd || exit /b 1
echo Ready. Run CSU Companion.exe.
