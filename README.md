# GameTracker

Automatic Windows PC and Android gameplay tracker with a lightweight System Tray monitor, local dark-mode dashboard (`http://127.0.0.1:3847/`), global game search, instant Steam/Epic/Desktop detection, and optional 2-way Markdown/Git vault sync.

## Features

- **1-Click Windows Installer (`GameTracker-Setup-Win64.exe`):** Extracts cleanly to `%LOCALAPPDATA%\Programs\GameTracker` (no admin required), sets up portable Node.js if needed, creates Desktop and Start Menu shortcuts, and launches the System Tray and Dashboard.
- **Android App (`GameTracker-v1.1.0-android.apk`):** Native APK for Android 7+ that scans installed mobile games, reads screen-on playtime via Usage Access (`UsageStatsManager`), searches Steam's worldwide catalog, and syncs with your PC or live public vault URL.
- **Full Dashboard Management:** Live Now Playing banner with 1-click `.exe` ignore, edit game title/section/rating/status/playtime/notes, grid and list views, and full GitHub comments/suggestions moderation when configured.
- **Global Game Search:** Searches Steam's worldwide catalog plus Wikipedia's global game index with cover thumbnails and 1-click add to your library.
- **Automatic Detection & Install Watcher:** Scans Steam libraries (`libraryfolders.vdf`), Epic Games manifests, Desktop shortcuts, and custom folders, and watches them in real time so new installs show up right away.
- **Optional 2-Way Hugo / Git / Vercel Sync:** Generates clean Markdown game cards with cover images, ratings, playtime pills, broadcast announcements, and a site comment widget.

## Download Releases (Windows EXE, Portable ZIP & Android APK)

- **Windows 10 / 11 Installer (`GameTracker-Setup-Win64.exe`):** Download from [GitHub Releases](https://github.com/revws/GameTracker/releases/latest) and run to install into `%LOCALAPPDATA%\Programs\GameTracker`.
- **Windows Portable ZIP (`GameTracker-Portable-Win64.zip`):** Extract and inspect every readable `.mjs` and `.html` file before launching `start.bat` or `GameTrackerTray.exe`.
- **Android 7+ (`GameTracker-v1.1.0-android.apk`):** Signed APK available from [GitHub Releases](https://github.com/revws/GameTracker/releases/latest).

## Security, SmartScreen & Verification

- **100% Open Source & Local Only:** All tracking runs locally on `127.0.0.1:3847` with zero telemetry, zero obfuscation, and zero hidden background network calls unless you configure your own Git vault or search Steam/Wikipedia.
- **Unsigned Open-Source SmartScreen Notice:** Because GameTracker is a free MIT open-source project without a paid commercial Authenticode certificate, Windows SmartScreen may show an "Unknown publisher" notice on newly downloaded EXEs. Every release binary includes full PE version metadata, an `asInvoker` manifest (never asks for Admin/UAC), Microsoft Defender `MpCmdRun` clean verification, and matching `SHA256SUMS.txt` hashes. You can also verify hashes via PowerShell:
  ```powershell
  Get-FileHash GameTracker-Setup-Win64.exe -Algorithm SHA256
  ```
- **Run Straight From Readable Source:** Prefer not running prebuilt EXEs? Clone the repo and run `install.bat` or `start.bat` directly with Node.js.

## Quick Start (From Source)

1. Clone this repository:
   ```powershell
   git clone https://github.com/revws/GameTracker.git
   cd GameTracker
   ```
2. Double-click **`install.bat`** (or run `.\install.bat` in PowerShell).
3. The **GameTracker** icon appears in your Windows System Tray and opens **`http://127.0.0.1:3847/`** cleanly.

## Requirements

- **Windows 10 or Windows 11**
- **Node.js v20+** (automatically provisioned by the Windows installer or `install.bat` if missing)
