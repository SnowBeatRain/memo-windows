# Shared compiler and WebUI staging helpers for build-dev.ps1 and build-installer.ps1
$ErrorActionPreference = 'Stop'

function Get-CscPath {
    $csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path $csc)) {
        throw "Could not find .NET Framework C# compiler at: $csc"
    }
    return $csc
}

function Get-AppName {
    return (-join [char[]](0x5907, 0x5FD8, 0x5F55))
}

function Get-AppSourceFiles([string]$repoRoot) {
    $verCs = Join-Path $repoRoot 'vendor\AppVersion.g.cs'
    $appSources = Get-ChildItem (Join-Path $repoRoot 'src\App') -Filter '*.cs' -File |
        Sort-Object Name |
        Select-Object -ExpandProperty FullName
    return @($verCs) + @($appSources)
}

function Copy-WebUI([string]$repoRoot, [string]$destDir) {
    $srcWeb = Join-Path $repoRoot 'src\WebUI'
    if (Test-Path $destDir) { Remove-Item $destDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null

    # Whitelist-copy only runtime web assets (exclude IDE files such as .vscode/)
    Get-ChildItem $srcWeb -Filter '*.html' -File | ForEach-Object {
        Copy-Item $_.FullName -Destination $destDir -Force
    }
    foreach ($sub in @('assets', 'css', 'js')) {
        $subSrc = Join-Path $srcWeb $sub
        if (Test-Path $subSrc) {
            $subDest = Join-Path $destDir $sub
            New-Item -ItemType Directory -Force -Path $subDest | Out-Null
            Get-ChildItem $subSrc -File | Where-Object { -not $_.Name.StartsWith('.') } | ForEach-Object {
                Copy-Item $_.FullName -Destination $subDest -Force
            }
        }
    }
}

function Invoke-CompileMainApp([string]$repoRoot, [string]$outExe) {
    $csc = Get-CscPath
    $wvDir = Join-Path $repoRoot 'vendor\webview2'
    $icoPath = Join-Path $repoRoot 'vendor\memo.ico'
    $wvCore = Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll'
    $wvWin = Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll'
    $sources = Get-AppSourceFiles $repoRoot

    $cscArgs = @(
        '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
        "/win32icon:$icoPath",
        "/out:$outExe",
        "/r:$wvCore",
        "/r:$wvWin",
        '/r:System.Windows.Forms.dll',
        '/r:System.Drawing.dll',
        '/r:System.Core.dll',
        '/r:System.Net.dll',
        '/r:System.IO.Compression.dll',
        '/r:System.IO.Compression.FileSystem.dll',
        '/r:System.Web.Extensions.dll'
    ) + $sources

    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0) { throw "Main app compile failed with exit code $LASTEXITCODE" }
}
