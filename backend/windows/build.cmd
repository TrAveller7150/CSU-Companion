@echo off
setlocal
cd /d "%~dp0..\.." || exit /b 1
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Missing .NET Framework compiler. Please install .NET Framework 4.8.
  exit /b 1
)
set "OUT=%~1"
if not defined OUT set "OUT=CSU Companion.exe"
"%CSC%" /nologo /target:winexe /codepage:65001 /optimize+ /win32icon:backend\windows\icon.ico /out:"%OUT%" backend\windows\Launcher.cs
exit /b %errorlevel%
