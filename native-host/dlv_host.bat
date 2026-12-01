@echo off
where python >nul 2>&1
if %errorlevel%==0 (
    python -u "%~dp0dlv_host.py"
) else (
    py -3 -u "%~dp0dlv_host.py"
)
