param(
    [Parameter(Position = 0)]
    [string]$Version,

    [ValidateSet('patch', 'minor', 'major')]
    [string]$Part,

    [switch]$Build,
    [switch]$Commit,
    [switch]$Tag
)
$ErrorActionPreference = 'Stop'

$scriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot    = Split-Path -Parent $scriptDir
$versionFile = Join-Path $repoRoot 'VERSION'

$current = '0.0.1'
if (Test-Path $versionFile) {
    $current = (Get-Content $versionFile -Raw).Trim()
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    if ([string]::IsNullOrWhiteSpace($Part)) {
        Write-Host "Current version: $current"
        Write-Host "Usage:"
        Write-Host "  .\scripts\bump-version.ps1 0.0.3 [-Build] [-Commit] [-Tag]"
        Write-Host "  .\scripts\bump-version.ps1 -Part patch [-Build] [-Commit] [-Tag]"
        exit 0
    }
    if ($current -notmatch '^(\d+)\.(\d+)\.(\d+)$') {
        throw "Current VERSION '$current' is not in X.Y.Z format."
    }
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    $pat = [int]$Matches[3]
    switch ($Part) {
        'major' { $maj++; $min = 0; $pat = 0 }
        'minor' { $min++; $pat = 0 }
        'patch' { $pat++ }
    }
    $Version = "$maj.$min.$pat"
}

$Version = $Version.Trim().TrimStart('v', 'V')
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Invalid version '$Version'. Expected semantic version X.Y.Z (e.g. 0.0.2)."
}

[IO.File]::WriteAllText($versionFile, "$Version`n", (New-Object System.Text.UTF8Encoding $false))
Write-Host "[version] Updated VERSION: $current -> $Version"

if ($Build) {
    & powershell -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'build-installer.ps1')
    if ($LASTEXITCODE -ne 0) { throw "Build failed" }
}

if ($Commit -or $Tag) {
    Push-Location $repoRoot
    try {
        git add VERSION
        if (Test-Path (Join-Path $repoRoot 'CHANGELOG.md')) { git add CHANGELOG.md }
        git commit -m "chore(release): bump version to v$Version"
        if ($Tag) {
            git tag -a "v$Version" -m "Release v$Version"
            Write-Host "[version] Created git tag v$Version"
        }
    } finally {
        Pop-Location
    }
}
