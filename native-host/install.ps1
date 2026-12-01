$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DistExe = Join-Path $ScriptDir "dist\dlv_host.exe"
$LocalExe = Join-Path $ScriptDir "dlv_host.exe"
$HostBat = Join-Path $ScriptDir "dlv_host.bat"
$ManifestDir = Join-Path $env:LOCALAPPDATA "dlv_host"
$ManifestPath = Join-Path $ManifestDir "dlv_host.json"
$RegPath = "HKCU:\Software\Mozilla\NativeMessagingHosts\dlv_host"

if (Test-Path $DistExe) {
    $HostTarget = $DistExe
} elseif (Test-Path $LocalExe) {
    $HostTarget = $LocalExe
} elseif (Test-Path $HostBat) {
    $HostTarget = $HostBat
} else {
    throw "Could not find dlv_host.exe or dlv_host.bat in $ScriptDir"
}

New-Item -ItemType Directory -Path $ManifestDir -Force | Out-Null

$Manifest = @{
    name               = "dlv_host"
    description        = "Media Archiver (DLV) Firefox extension native messaging host for yt-dlp"
    path               = $HostTarget
    type               = "stdio"
    allowed_extensions = @("media-archiver@vrum.github.io")
}

$Manifest | ConvertTo-Json -Depth 3 | Set-Content -Path $ManifestPath -Encoding UTF8

New-Item -Path $RegPath -Force | Out-Null
Set-ItemProperty -Path $RegPath -Name "(Default)" -Value $ManifestPath

Write-Host "Installed native host manifest: $ManifestPath"
Write-Host "Registered Firefox native host:  $RegPath"
Write-Host "Host launcher:                   $HostTarget"

if (Get-Command python -ErrorAction SilentlyContinue) {
    Write-Host "python found: $((Get-Command python).Source)"
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    Write-Host "py launcher found: $((Get-Command py).Source)"
} else {
    Write-Warning "Python 3 not found in PATH. Install Python 3 for yt-dlp native host support."
}

if (Get-Command yt-dlp -ErrorAction SilentlyContinue) {
    Write-Host "yt-dlp found: $(yt-dlp --version)"
} else {
    Write-Warning "yt-dlp not found in PATH. Install yt-dlp (e.g. winget install yt-dlp.yt-dlp)."
}

if (Get-Command ffmpeg -ErrorAction SilentlyContinue) {
    Write-Host "ffmpeg found: $((Get-Command ffmpeg).Source)"
} else {
    Write-Host "NOTE: ffmpeg not found. Some yt-dlp formats need ffmpeg for merging."
}
