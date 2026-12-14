@echo off
rem GeoDSL Math Tutor - launcher for restricted environments where pip cannot
rem write to system directories. Dependencies are unpacked into .deps by
rem scripts/fetch_deps.py and run with the system Python.
rem Usage: run-deps.bat [port]   (default port 8010)
cd /d %~dp0

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8010"

set "PY=python"

set "TMP=%~dp0.tmp"
set "TEMP=%~dp0.tmp"
if not exist .tmp mkdir .tmp

if not exist .deps\django (
    echo [1/3] Installing dependencies into .deps ...
    python scripts\fetch_deps.py
    if errorlevel 1 goto :err
)
set "PYTHONPATH=%~dp0.deps"
echo [2/3] Initializing database ...
"%PY%" manage.py migrate
if errorlevel 1 goto :err
echo [3/3] Starting server: http://127.0.0.1:%PORT%   (Ctrl+C to stop)
"%PY%" manage.py runserver 127.0.0.1:%PORT%
goto :eof

:err
echo.
echo Startup failed. Please make sure Python 3.10+ is in PATH,
echo or use run.bat instead.
pause
