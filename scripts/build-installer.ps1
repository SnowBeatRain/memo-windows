$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $scriptDir

& powershell -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'ensure-deps.ps1')
if ($LASTEXITCODE -ne 0) { throw "Dependency setup failed" }

$appName = -join [char[]](0x5907, 0x5FD8, 0x5F55)
$semVer  = (Get-Content (Join-Path $repoRoot 'VERSION') -Raw).Trim()
$verCs   = Join-Path $repoRoot 'vendor\AppVersion.g.cs'
$wvDir   = Join-Path $repoRoot 'vendor\webview2'
$icoPath = Join-Path $repoRoot 'vendor\memo.ico'
$csc     = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

$distDir  = Join-Path $repoRoot 'dist'
$stageDir = Join-Path $distDir '_stage'
$stageApp = Join-Path $stageDir 'app'

if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageApp | Out-Null

# 1. Stage WebView2 runtime libraries & WebUI
$wvCore = Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll'
$wvWin  = Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll'
$wvLoad = Join-Path $wvDir 'WebView2Loader.dll'

Copy-Item $wvCore -Destination $stageApp -Force
Copy-Item $wvWin  -Destination $stageApp -Force
Copy-Item $wvLoad -Destination $stageApp -Force
Copy-Item (Join-Path $repoRoot 'src\WebUI') -Destination (Join-Path $stageApp 'ui') -Recurse -Force

# 2. Compile main app executable
$stageMainExe = Join-Path $stageDir ($appName + '.exe')
$mainArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$icoPath",
    "/out:$stageMainExe",
    "/r:$wvCore",
    "/r:$wvWin",
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Core.dll',
    '/r:System.Net.dll',
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    '/r:System.Web.Extensions.dll',
    $verCs,
    (Join-Path $repoRoot 'src\App\ReleaseUpdate.cs'),
    (Join-Path $repoRoot 'src\App\FolderMediaFiles.cs'),
    (Join-Path $repoRoot 'src\App\DesktopNoteForm.cs'),
    (Join-Path $repoRoot 'src\App\Program.cs')
)
& $csc @mainArgs
if ($LASTEXITCODE -ne 0) { throw "Main app compile failed with exit code $LASTEXITCODE" }

# 3. Compile Uninstall.exe
$uninstExe = Join-Path $stageDir 'Uninstall.exe'
$uninstArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$icoPath",
    "/out:$uninstExe",
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Core.dll',
    $verCs,
    (Join-Path $repoRoot 'src\Installer\Uninstall.cs')
)
& $csc @uninstArgs
if ($LASTEXITCODE -ne 0) { throw "Uninstall.exe compile failed with exit code $LASTEXITCODE" }

# 4. Create Portable ZIP & embedded payload.zip (ASCII-safe release filenames for GitHub Releases)
Get-ChildItem $distDir -Filter '*Setup*.exe' -ErrorAction SilentlyContinue | Remove-Item -Force
Get-ChildItem $distDir -Filter '*Portable*.zip' -ErrorAction SilentlyContinue | Remove-Item -Force
$portableZip = Join-Path $distDir ("Memo-Windows-Portable-v{0}.zip" -f $semVer)
$payloadZip  = Join-Path $distDir '_payload.zip'
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Copy-Item $payloadZip -Destination $portableZip -Force

# 5. Compile single-file Setup.exe installer
$setupExe = Join-Path $distDir ("Memo-Windows-Setup-v{0}.exe" -f $semVer)
$setupArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$icoPath",
    "/out:$setupExe",
    "/resource:$payloadZip,payload.zip",
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Core.dll',
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    $verCs,
    (Join-Path $repoRoot 'src\Installer\Setup.cs')
)
& $csc @setupArgs
if ($LASTEXITCODE -ne 0) { throw "Setup.exe compile failed with exit code $LASTEXITCODE" }

# Cleanup staging files
Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue

$sizeKB = [Math]::Round((Get-Item $setupExe).Length / 1KB, 1)
Write-Host "[build-installer] Done!"
Write-Host "  Installer : $setupExe ($sizeKB KB)"
Write-Host "  Portable  : $portableZip"
