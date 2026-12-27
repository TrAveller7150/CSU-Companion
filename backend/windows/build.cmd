@echo off
setlocal
cd /d "%~dp0..\.." || exit /b 1
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Missing .NET Framework compiler. Please install .NET Framework 4.8.
  exit /b 1
)
"%CSC%" /nologo /target:winexe /codepage:65001 /optimize+ /win32icon:frontend\src-tauri\icons\icon.ico /out:"CSU Companion.exe" backend\windows\Launcher.cs
exit /b %errorlevel%
