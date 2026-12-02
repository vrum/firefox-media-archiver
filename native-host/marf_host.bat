@echo off
where python >nul 2>&1
if %errorlevel%==0 (
    python -u "%~dp0marf_host.py"
) else (
    py -3 -u "%~dp0marf_host.py"
)
