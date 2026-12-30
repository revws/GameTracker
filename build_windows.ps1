$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (-not (Test-Path $csc)) { throw "C# compiler not found at $csc" }

$ico = Join-Path $PSScriptRoot "assets\gametracker.ico"
if (-not (Test-Path $ico)) { throw "Icon file not found at $ico" }
$manifest = Join-Path $PSScriptRoot "assets\app.manifest"
if (-not (Test-Path $manifest)) { throw "Manifest file not found at $manifest" }

New-Item -ItemType Directory -Force -Path "release" | Out-Null

Write-Host "1. Compiling release\GameTrackerTray.exe with custom icon & manifest..."
& $csc /nologo /target:winexe /win32icon:"$ico" /win32manifest:"$manifest" /out:"release\GameTrackerTray.exe" `
  /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll `
  "GameTrackerTray.cs"
if ($LASTEXITCODE -ne 0) { throw "Tray compile failed" }

Write-Host "2. Packaging GameTrackerBundle.zip & Portable ZIP..."
$stage = Join-Path $env:TEMP "gt_stage_$(Get-Random)"
$bundleZip = Join-Path $PSScriptRoot "installer\GameTrackerBundle.zip"
$portableZip = Join-Path $PSScriptRoot "release\GameTracker-Portable-Win64.zip"
if (Test-Path $bundleZip) { Remove-Item $bundleZip -Force }
if (Test-Path $portableZip) { Remove-Item $portableZip -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stage "public"), (Join-Path $stage "assets") | Out-Null

$coreFiles = @("server.mjs", "scanner.mjs", "store.mjs", "seed.mjs", "vault_sync.mjs", "package.json", "start.bat", "install.bat", "README.md", "LICENSE")
foreach ($f in $coreFiles) {
  if (Test-Path $f) { Copy-Item $f (Join-Path $stage $f) -Force }
}
Copy-Item "release\GameTrackerTray.exe" (Join-Path $stage "GameTrackerTray.exe") -Force
Copy-Item "public\index.html" (Join-Path $stage "public\index.html") -Force
Copy-Item "assets\gametracker.ico" (Join-Path $stage "assets\gametracker.ico") -Force
Copy-Item "assets\icon-512.png" (Join-Path $stage "assets\icon-512.png") -Force

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $bundleZip)
Copy-Item $bundleZip $portableZip -Force
Remove-Item $stage -Recurse -Force

Write-Host "3. Compiling release\GameTracker-Setup-Win64.exe with custom icon & manifest..."
& $csc /nologo /target:winexe /win32icon:"$ico" /win32manifest:"$manifest" /out:"release\GameTracker-Setup-Win64.exe" `
  /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
  /resource:"$bundleZip,GameTrackerBundle.zip" `
  "installer\GameTrackerSetup.cs"
if ($LASTEXITCODE -ne 0) { throw "Installer compile failed" }

Write-Host "4. Writing SHA256SUMS.txt..."
$hashFiles = @("release\GameTracker-Setup-Win64.exe", "release\GameTracker-Portable-Win64.zip", "release\GameTrackerTray.exe")
if (Test-Path "release\GameTracker-v1.1.0-android.apk") { $hashFiles += "release\GameTracker-v1.1.0-android.apk" }
Get-FileHash $hashFiles -Algorithm SHA256 |
  ForEach-Object { "$($_.Hash.ToLower())  $([System.IO.Path]::GetFileName($_.Path))" } |
  Set-Content "release\SHA256SUMS.txt" -Encoding ASCII

Write-Host "Built Windows release binaries:"
Get-ChildItem "release\*" | Select-Object Name, Length
