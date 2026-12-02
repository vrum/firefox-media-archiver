$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $ScriptDir
try {
    $PyCmd = if (Get-Command python -ErrorAction SilentlyContinue) { "python" }
             elseif (Get-Command py -ErrorAction SilentlyContinue) { "py" }
             else { throw "Python 3 is required to build marf_host.exe" }

    Write-Host "Ensuring PyInstaller is installed..."
    & $PyCmd -m pip install --upgrade pyinstaller

    Write-Host "Building standalone marf_host.exe (console/stdio mode for Firefox native messaging)..."
    & $PyCmd -m PyInstaller --onefile --console --clean --name marf_host marf_host.py

    $OutExe = Join-Path $ScriptDir "dist\marf_host.exe"
    if (-not (Test-Path $OutExe)) {
        throw "Build succeeded but $OutExe was not found"
    }
    Write-Host "Built: $OutExe"
    Write-Host "Run .\native-host\install.ps1 to register marf_host.exe with Firefox."
} finally {
    Pop-Location
}
