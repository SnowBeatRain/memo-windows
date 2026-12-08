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

# 2. Ensure multi-size application icon exists in vendor\memo.ico (sync from tracked assets\memo.ico)
$trackedIco = Join-Path $repoRoot 'assets\memo.ico'
if (Test-Path $trackedIco) {
    $needCopy = -not (Test-Path $icoPath)
    if (-not $needCopy) {
        $srcHash = (Get-FileHash $trackedIco -Algorithm SHA256).Hash
        $dstHash = (Get-FileHash $icoPath -Algorithm SHA256).Hash
        $needCopy = ($srcHash -ne $dstHash)
    }
    if ($needCopy) {
        Copy-Item $trackedIco -Destination $icoPath -Force
        Write-Host "[deps] Synced vendor\memo.ico from assets\memo.ico."
    }
} elseif (-not (Test-Path $icoPath)) {
    Write-Host "[deps] Generating fallback Morandi memo.ico..."
    function New-NotesIconPng([int]$size) {
        $bmp = New-Object System.Drawing.Bitmap $size, $size
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $path = New-Object System.Drawing.Drawing2D.GraphicsPath
        $pagePath = New-Object System.Drawing.Drawing2D.GraphicsPath
        $foldPath = New-Object System.Drawing.Drawing2D.GraphicsPath
        $ribbonPath = New-Object System.Drawing.Drawing2D.GraphicsPath
        $sageBrush = $null; $paperBrush = $null; $foldBrush = $null; $ribbonBrush = $null; $stickyBrush = $null; $stripBrush = $null
        $ms = New-Object System.IO.MemoryStream
        try {
            $g.SmoothingMode = 'HighQuality'
            $g.PixelOffsetMode = 'HighQuality'
            $g.Clear([System.Drawing.Color]::Transparent)

            $m = [Math]::Max(1, [int][Math]::Round($size * 0.05))
            $w = $size - 2 * $m
            $r = [Math]::Max(4, [int][Math]::Round($size * 0.24))

            $path.AddArc($m, $m, $r, $r, 180, 90)
            $path.AddArc($m + $w - $r, $m, $r, $r, 270, 90)
            $path.AddArc($m + $w - $r, $m + $w - $r, $r, $r, 0, 90)
            $path.AddArc($m, $m + $w - $r, $r, $r, 90, 90)
            $path.CloseFigure()

            $sageBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 133, 148, 131))
            $g.FillPath($sageBrush, $path)

            $px = $size * 0.24; $py = $size * 0.19; $pw = $size * 0.49; $ph = $size * 0.62; $fold = $size * 0.12
            $pagePath.AddPolygon([System.Drawing.PointF[]]@(
                (New-Object System.Drawing.PointF $px, $py),
                (New-Object System.Drawing.PointF ($px + $pw - $fold), $py),
                (New-Object System.Drawing.PointF ($px + $pw), ($py + $fold)),
                (New-Object System.Drawing.PointF ($px + $pw), ($py + $ph)),
                (New-Object System.Drawing.PointF $px, ($py + $ph))
            ))
            $paperBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 248, 245, 235))
            $g.FillPath($paperBrush, $pagePath)

            $foldPath.AddPolygon([System.Drawing.PointF[]]@(
                (New-Object System.Drawing.PointF ($px + $pw - $fold), $py),
                (New-Object System.Drawing.PointF ($px + $pw - $fold), ($py + $fold)),
                (New-Object System.Drawing.PointF ($px + $pw), ($py + $fold))
            ))
            $foldBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 234, 228, 211))
            $g.FillPath($foldBrush, $foldPath)

            $rx = $size * 0.32; $rw = $size * 0.082; $rh = $size * 0.12
            $ribbonPath.AddPolygon([System.Drawing.PointF[]]@(
                (New-Object System.Drawing.PointF $rx, $py),
                (New-Object System.Drawing.PointF ($rx + $rw), $py),
                (New-Object System.Drawing.PointF ($rx + $rw), ($py + $rh)),
                (New-Object System.Drawing.PointF ($rx + $rw * 0.5), ($py + $rh * 0.76)),
                (New-Object System.Drawing.PointF $rx, ($py + $rh))
            ))
            $ribbonBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 200, 90, 59))
            $g.FillPath($ribbonBrush, $ribbonPath)

            $state = $g.Save()
            $g.TranslateTransform($size * 0.48, $size * 0.56)
            $g.RotateTransform(-9.5)
            $sw = $size * 0.32
            $stickyBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 229, 194, 125))
            $stripBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 219, 182, 110))
            $g.FillRectangle($stickyBrush, 0, 0, $sw, $sw)
            $g.FillRectangle($stripBrush, 0, 0, $sw, $sw * 0.19)
            $g.Restore($state)

            $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
            return ,$ms.ToArray()
        } finally {
            if ($stripBrush) { $stripBrush.Dispose() }
            if ($stickyBrush) { $stickyBrush.Dispose() }
            if ($ribbonBrush) { $ribbonBrush.Dispose() }
            if ($foldBrush) { $foldBrush.Dispose() }
            if ($paperBrush) { $paperBrush.Dispose() }
            if ($sageBrush) { $sageBrush.Dispose() }
            $ribbonPath.Dispose(); $foldPath.Dispose(); $pagePath.Dispose(); $path.Dispose()
            $g.Dispose(); $bmp.Dispose(); $ms.Dispose()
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
