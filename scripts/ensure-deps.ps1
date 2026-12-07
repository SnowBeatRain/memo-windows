$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $scriptDir
$vendorDir = Join-Path $repoRoot 'vendor'
$wvDir     = Join-Path $vendorDir 'webview2'
$icoPath   = Join-Path $vendorDir 'memo.ico'

New-Item -ItemType Directory -Force -Path $wvDir | Out-Null

# 1. Ensure pinned & SHA-256 verified Microsoft.Web.WebView2 SDK binaries exist in vendor\webview2
$wvVersion = '1.0.4370.26'
$expectedHashes = @{
    'Microsoft.Web.WebView2.Core.dll'     = '43319abb99f77a74cc7e05c987e8e3dc9029bfd95bb2bbb9eef61c4976998313'
    'Microsoft.Web.WebView2.WinForms.dll' = 'ad7fa76950f997368c17e8cc83cbaa2e75f8f9b4e66ad793ced7db82cb66caec'
    'WebView2Loader.dll'                  = '37996d81f0f3a13e93549f74f722fce25d70b00e93e4a470c34b75d7231bfd1d'
}

function Test-WebView2Binaries {
    foreach ($name in $expectedHashes.Keys) {
        $p = Join-Path $wvDir $name
        if (-not (Test-Path $p)) { return $false }
        $actual = (Get-FileHash $p -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expectedHashes[$name]) { return $false }
    }
    return $true
}

if (-not (Test-WebView2Binaries)) {
    Write-Host "[deps] Downloading pinned Microsoft.Web.WebView2 SDK ($wvVersion) from NuGet..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $tmpZip = Join-Path $vendorDir "webview2_$wvVersion.zip"
    $tmpExt = Join-Path $vendorDir "pkg_tmp"
    if (Test-Path $tmpExt) { Remove-Item $tmpExt -Recurse -Force }
    try {
        Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wvVersion/microsoft.web.webview2.$wvVersion.nupkg" -OutFile $tmpZip
        Expand-Archive -Path $tmpZip -DestinationPath $tmpExt -Force
        Copy-Item (Join-Path $tmpExt 'lib\net462\Microsoft.Web.WebView2.Core.dll') -Destination (Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll') -Force
        Copy-Item (Join-Path $tmpExt 'lib\net462\Microsoft.Web.WebView2.WinForms.dll') -Destination (Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll') -Force
        Copy-Item (Join-Path $tmpExt 'runtimes\win-x64\native\WebView2Loader.dll') -Destination (Join-Path $wvDir 'WebView2Loader.dll') -Force
    } finally {
        Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
        Remove-Item $tmpExt -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-WebView2Binaries)) {
        throw "WebView2 SDK ($wvVersion) SHA-256 verification failed."
    }
    Write-Host "[deps] WebView2 SDK ($wvVersion) verified and ready."
}

# 2. Ensure multi-size application icon exists in vendor\memo.ico
if (-not (Test-Path $icoPath)) {
    Write-Host "[deps] Generating multi-resolution memo.ico..."
    function New-NotesIconPng([int]$size) {
        $bmp = New-Object System.Drawing.Bitmap $size, $size
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $path = New-Object System.Drawing.Drawing2D.GraphicsPath
        $paperBrush = $null; $hdrBrush = $null; $sepPen = $null; $linePen = $null; $borderPen = $null
        $ms = New-Object System.IO.MemoryStream
        try {
            $g.SmoothingMode = 'HighQuality'
            $g.PixelOffsetMode = 'HighQuality'
            $g.Clear([System.Drawing.Color]::Transparent)

            $m = [Math]::Max(1, [int][Math]::Round($size * 0.06))
            $w = $size - 2 * $m
            $r = [Math]::Max(4, [int][Math]::Round($size * 0.23))

            $path.AddArc($m, $m, $r, $r, 180, 90)
            $path.AddArc($m + $w - $r, $m, $r, $r, 270, 90)
            $path.AddArc($m + $w - $r, $m + $w - $r, $r, $r, 0, 90)
            $path.AddArc($m, $m + $w - $r, $r, $r, 90, 90)
            $path.CloseFigure()

            $paperBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 252, 252, 254))
            $g.FillPath($paperBrush, $path)
            $g.SetClip($path)

            $hdrH = [int][Math]::Round($size * 0.31)
            $gradRect = New-Object System.Drawing.Rectangle 0, 0, $size, ([Math]::Max(2, $hdrH))
            $hdrBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
                $gradRect,
                ([System.Drawing.Color]::FromArgb(255, 255, 214, 10)),
                ([System.Drawing.Color]::FromArgb(255, 244, 180, 0)),
                90.0
            )
            $g.FillRectangle($hdrBrush, $gradRect)

            $sepPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(190, 212, 155, 0)), ([Math]::Max(1.0, $size * 0.02))
            $g.DrawLine($sepPen, 0, $hdrH, $size, $hdrH)

            $linePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(180, 208, 208, 214)), ([Math]::Max(1.0, $size * 0.028))
            foreach ($f in 0.49, 0.64, 0.79) {
                $y = [int][Math]::Round($size * $f)
                $g.DrawLine($linePen, [int]($size * 0.17), $y, [int]($size * 0.83), $y)
            }

            $g.ResetClip()
            $borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(45, 0, 0, 0)), ([Math]::Max(1.0, $size * 0.02))
            $g.DrawPath($borderPen, $path)

            $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
            return ,$ms.ToArray()
        } finally {
            if ($borderPen) { $borderPen.Dispose() }
            if ($linePen) { $linePen.Dispose() }
            if ($sepPen) { $sepPen.Dispose() }
            if ($hdrBrush) { $hdrBrush.Dispose() }
            if ($paperBrush) { $paperBrush.Dispose() }
            $path.Dispose()
            $g.Dispose()
            $bmp.Dispose()
            $ms.Dispose()
        }
    }

    $sizes = 16, 24, 32, 48, 64, 128, 256
    $pngs = @()
    foreach ($s in $sizes) { $pngs += ,(New-NotesIconPng $s) }
    $ico = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter $ico
    try {
        $bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        for ($i = 0; $i -lt $sizes.Count; $i++) {
            $s = $sizes[$i]; $d = if ($s -ge 256) { 0 } else { $s }
            $bw.Write([byte]$d); $bw.Write([byte]$d); $bw.Write([byte]0); $bw.Write([byte]0)
            $bw.Write([uint16]1); $bw.Write([uint16]32)
            $bw.Write([uint32]$pngs[$i].Length)
            $bw.Write([uint32]$offset)
            $offset += $pngs[$i].Length
        }
        foreach ($p in $pngs) { $bw.Write($p) }
        $bw.Flush()
        [IO.File]::WriteAllBytes($icoPath, $ico.ToArray())
    } finally {
        $bw.Dispose()
        $ico.Dispose()
    }
}

# 3. Generate vendor\AppVersion.g.cs from root VERSION file
$verFile = Join-Path $repoRoot 'VERSION'
$semVer  = if (Test-Path $verFile) { (Get-Content $verFile -Raw).Trim() } else { '0.0.2' }
if ($semVer -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid VERSION format: $semVer" }
$asmVer  = "$semVer.0"
$verCs   = @"
using System.Reflection;
[assembly: AssemblyVersion("$asmVer")]
[assembly: AssemblyFileVersion("$asmVer")]
[assembly: AssemblyInformationalVersion("$semVer")]
internal static class BuildVersion { public const string Current = "$semVer"; }
"@
[IO.File]::WriteAllText((Join-Path $vendorDir 'AppVersion.g.cs'), $verCs, (New-Object System.Text.UTF8Encoding $false))
