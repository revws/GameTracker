$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$jdk = "C:\Users\Win11\jdk-17.0.21.0.2+1\bin"
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$bt = "$sdk\build-tools\34.0.0"
$platform = "$sdk\platforms\android-34\android.jar"

$aapt2 = "$bt\aapt2.exe"
$d8 = "$bt\d8.bat"
$zipalign = "$bt\zipalign.exe"
$apksigner = "$bt\apksigner.bat"
$javac = "$jdk\javac.exe"
$keytool = "$jdk\keytool.exe"

foreach ($req in @($aapt2, $d8, $zipalign, $apksigner, $javac, $keytool, $platform)) {
  if (-not (Test-Path $req)) { throw "Required Android/JDK tool missing: $req" }
}

$andDir = Join-Path $PSScriptRoot "android"
$buildDir = Join-Path $andDir "build"
if (Test-Path $buildDir) { Remove-Item $buildDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path "$buildDir\res_flat","$buildDir\gen","$buildDir\classes","$buildDir\dex","release" | Out-Null

Write-Host "1. Verifying Android launcher icon assets..."
if (-not (Test-Path "$andDir\res\mipmap-xxxhdpi\ic_launcher.png")) { throw "Missing Android launcher icons in android\res" }

Write-Host "2. Compiling resources with aapt2..."
& $aapt2 compile --dir "$andDir\res" -o "$buildDir\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "3. Linking base APK with aapt2..."
& $aapt2 link `
  -o "$buildDir\base.apk" `
  -I $platform `
  --manifest "$andDir\AndroidManifest.xml" `
  -A "$andDir\assets" `
  --java "$buildDir\gen" `
  "$buildDir\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "4. Compiling Java sources..."
$javaFiles = Get-ChildItem "$andDir\src","$buildDir\gen" -Recurse -Filter *.java | ForEach-Object { $_.FullName }
& $javac --release 8 -classpath $platform -d "$buildDir\classes" $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "5. Converting classes to DEX via d8..."
$classFiles = Get-ChildItem "$buildDir\classes" -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& $d8 --min-api 24 --lib $platform --output "$buildDir\dex" $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "6. Packaging classes.dex into APK..."
Copy-Item "$buildDir\base.apk" "$buildDir\unaligned.zip" -Force
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$buildDir\unaligned.zip", [System.IO.Compression.ZipArchiveMode]::Update)
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$buildDir\dex\classes.dex", "classes.dex") | Out-Null
$zip.Dispose()

Write-Host "7. Zipaligning..."
$alignedApk = "$buildDir\aligned.apk"
& $zipalign -f -p 4 "$buildDir\unaligned.zip" $alignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "8. Signing APK..."
$keystore = Join-Path $PSScriptRoot "android\gametracker-release.jks"
if (-not (Test-Path $keystore)) {
  & $keytool -genkeypair -v -keystore $keystore -storepass "GameTracker2026" -keypass "GameTracker2026" -alias "gametracker" -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=GameTracker, OU=Apps, O=revws"
  if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

$finalApk = Join-Path $PSScriptRoot "release\GameTracker-v1.1.0-android.apk"
& $apksigner sign --ks $keystore --ks-pass "pass:GameTracker2026" --key-pass "pass:GameTracker2026" --ks-key-alias "gametracker" --out $finalApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

& $apksigner verify $finalApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

Write-Host "Built & signed Android APK:"
Get-Item $finalApk | Select-Object Name, Length
