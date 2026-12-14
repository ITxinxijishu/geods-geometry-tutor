@echo off
rem GeoDSL Math Tutor - one-click launcher (Windows)
rem Usage: run.bat [port]   (default port 8010)
cd /d %~dp0

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8010"

if not exist .tmp mkdir .tmp
set "TMP=%~dp0.tmp"
set "TEMP=%~dp0.tmp"

rem ---- 1) 优先使用项目内的虚拟环境 -------------------------------------
set "PY="
if exist .venv\Scripts\python.exe set "PY=%~dp0.venv\Scripts\python.exe"
if not "%PY%"=="" goto :install_venv

echo [1/4] Virtual environment not found, creating .venv ...
python -m venv .venv 2>nul
if exist .venv\Scripts\python.exe set "PY=%~dp0.venv\Scripts\python.exe"
if not "%PY%"=="" goto :install_venv

rem ---- 2) 回退：把依赖解压到 .deps，用系统 Python 运行 -----------------
echo [1/4] venv unavailable, falling back to .deps mode ...
if exist .deps\django goto :deps_ok
python scripts\fetch_deps.py
if errorlevel 1 goto :err
:deps_ok
set "PYTHONPATH=%~dp0.deps"
set "PY=python"
goto :run

:install_venv
"%PY%" -m pip install -r requirements.txt -q

:run
echo [2/4] Initializing database ...
"%PY%" manage.py migrate
if errorlevel 1 goto :err
echo [3/4] Starting server: http://127.0.0.1:%PORT%   (Ctrl+C to stop)
"%PY%" manage.py runserver 127.0.0.1:%PORT%
goto :eof

:err
echo.
echo Startup failed. Please check:
echo   1) Python 3.8-3.12 is installed and in PATH;
echo   2) Network is available (Django is downloaded on first use);
echo   3) Port %PORT% is free (try: run.bat 8020).
pause
