@echo off
setlocal
cd /d "%~dp0"

set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"

if not exist "%CSC%" (
  echo [ERROR] .NET Framework C# compiler not found at %CSC%.
  exit /b 1
)

echo Building GameTrackerTray.exe...
"%CSC%" /nologo /target:winexe /out:"GameTrackerTray.exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "GameTrackerTray.cs"
if errorlevel 1 (
  echo [ERROR] Compilation failed.
  exit /b 1
)

echo Build succeeded: %~dp0GameTrackerTray.exe
endlocal
