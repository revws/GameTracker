@echo off
setlocal
cd /d "%~dp0"

if not exist "GameTrackerTray.exe" (
  call build.bat
  if errorlevel 1 exit /b 1
)

start "" "%~dp0GameTrackerTray.exe"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:3847/"
echo GameTracker started in the Windows System Tray.
echo Dashboard: http://127.0.0.1:3847/
endlocal
