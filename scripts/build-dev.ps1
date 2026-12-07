param(
    [switch]$Run,
    [switch]$DevTools
)
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $scriptDir

& powershell -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'ensure-deps.ps1')
if ($LASTEXITCODE -ne 0) { throw "Dependency setup failed" }

. (Join-Path $scriptDir 'compile-common.ps1')

$appName = Get-AppName
$outDir  = Join-Path $repoRoot 'dist\portable'
$appBin  = Join-Path $outDir 'app'
$uiDest  = Join-Path $appBin 'ui'
$exePath = Join-Path $outDir ($appName + '.exe')

Get-Process | Where-Object {
    try { $_.Path -eq $exePath } catch { $false }
} | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 200

New-Item -ItemType Directory -Force -Path $appBin | Out-Null

$wvDir  = Join-Path $repoRoot 'vendor\webview2'
Copy-Item (Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll') -Destination $appBin -Force
Copy-Item (Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll') -Destination $appBin -Force
Copy-Item (Join-Path $wvDir 'WebView2Loader.dll') -Destination $appBin -Force

Copy-WebUI $repoRoot $uiDest
Invoke-CompileMainApp $repoRoot $exePath

Write-Host "[build-dev] Built portable app: $exePath"
if ($Run) {
    $launchArgs = @()
    if ($DevTools) { $launchArgs += '--devtools' }
    Start-Process -FilePath $exePath -WorkingDirectory $outDir -ArgumentList $launchArgs
}
