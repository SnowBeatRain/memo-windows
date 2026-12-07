param(
    [switch]$Run,
    [switch]$DevTools
)
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $scriptDir

& powershell -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'ensure-deps.ps1')
if ($LASTEXITCODE -ne 0) { throw "Dependency setup failed" }

$appName = -join [char[]](0x5907, 0x5FD8, 0x5F55)
$outDir  = Join-Path $repoRoot 'dist\portable'
$appBin  = Join-Path $outDir 'app'
$uiDest  = Join-Path $appBin 'ui'
$exePath = Join-Path $outDir ($appName + '.exe')

Get-Process | Where-Object {
    try { $_.Path -eq $exePath } catch { $false }
} | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 200

New-Item -ItemType Directory -Force -Path $appBin | Out-Null

$wvDir   = Join-Path $repoRoot 'vendor\webview2'
$icoPath = Join-Path $repoRoot 'vendor\memo.ico'
$wvCore  = Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll'
$wvWin   = Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll'
$wvLoad  = Join-Path $wvDir 'WebView2Loader.dll'

Copy-Item $wvCore -Destination $appBin -Force
Copy-Item $wvWin  -Destination $appBin -Force
Copy-Item $wvLoad -Destination $appBin -Force

if (Test-Path $uiDest) { Remove-Item $uiDest -Recurse -Force }
Copy-Item (Join-Path $repoRoot 'src\WebUI') -Destination $uiDest -Recurse -Force

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$cscArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$icoPath",
    "/out:$exePath",
    "/r:$wvCore",
    "/r:$wvWin",
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Core.dll',
    '/r:System.Net.dll',
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    '/r:System.Web.Extensions.dll',
    (Join-Path $repoRoot 'vendor\AppVersion.g.cs'),
    (Join-Path $repoRoot 'src\App\ReleaseUpdate.cs'),
    (Join-Path $repoRoot 'src\App\FolderMediaFiles.cs'),
    (Join-Path $repoRoot 'src\App\DesktopNoteForm.cs'),
    (Join-Path $repoRoot 'src\App\Program.cs')
)
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }

Write-Host "[build-dev] Built portable app: $exePath"
if ($Run) {
    $launchArgs = @()
    if ($DevTools) { $launchArgs += '--devtools' }
    Start-Process -FilePath $exePath -WorkingDirectory $outDir -ArgumentList $launchArgs
}
