@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "PATH=%ProgramFiles%\nodejs;%PATH%"
  ) else (
    echo Node.js not found. Attempting automatic install via winget...
    where winget >nul 2>&1
    if errorlevel 1 (
      echo [ERROR] Please install Node.js LTS from https://nodejs.org/ and re-run install.bat.
      pause
      exit /b 1
    )
    winget install --id OpenJS.NodeJS.LTS -e --source winget
    if errorlevel 1 (
      echo [ERROR] Node.js installation failed. Install manually from https://nodejs.org/
      pause
      exit /b 1
    )
  )
)

call build.bat
if errorlevel 1 (
  pause
  exit /b 1
)

powershell -NoProfile -Command "$sh = New-Object -ComObject WScript.Shell; foreach ($dir in @([Environment]::GetFolderPath('Desktop'), ($env:APPDATA + '\Microsoft\Windows\Start Menu\Programs'))) { $sc = $sh.CreateShortcut((Join-Path $dir 'GameTracker.lnk')); $sc.TargetPath = '%~dp0GameTrackerTray.exe'; $sc.WorkingDirectory = '%~dp0'; $sc.Save() }"

start "" "%~dp0GameTrackerTray.exe"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:3847/"
echo GameTracker is installed, running in the System Tray, and set to start with Windows!
endlocal
