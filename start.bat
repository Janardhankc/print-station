@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title Smart Print Station - Launcher

if "%PORT%"=="" set "PORT=4321"
set "APP_URL=http://127.0.0.1:%PORT%"

echo ========================================================
echo         Smart Print Station - Start / Restart
echo ========================================================
echo.

REM 1. Ensure Node.js is available
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed.
    echo Please run setup.bat first or install Node.js 20+ from https://nodejs.org/
    pause
    exit /b 1
)

REM 2. Stop any existing server listening on PORT
echo [1/3] Checking for running server on port %PORT%...
set "STOPPED_ANY=0"

for /f "tokens=5" %%p in ('netstat -ano -p tcp 2^>nul ^| findstr /R /C:":%PORT% .*LISTENING"') do (
    if not "%%p"=="0" (
        echo       Stopping existing process PID %%p on port %PORT%...
        taskkill /F /T /PID %%p >nul 2>nul
        set "STOPPED_ANY=1"
    )
)

REM Also close any stray node server.mjs window/process from this folder
powershell -NoProfile -NonInteractive -Command ^
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul

if "!STOPPED_ANY!"=="1" (
    echo [OK] Previous server stopped. Waiting for port to clear...
    timeout /t 1 /nobreak >nul
) else (
    echo [OK] No previous server running on port %PORT%.
)

REM 3. Start Smart Print Station server in a minimized window
echo.
echo [2/3] Starting Smart Print Station server on %APP_URL% ...
start "Smart Print Station Server" /MIN cmd /c "cd /d ""%~dp0"" && set PORT=%PORT% && node server.mjs"

REM Wait until server responds (up to ~6 seconds)
set "READY=0"
for /l %%i in (1,1,12) do (
    powershell -NoProfile -NonInteractive -Command ^
        "try { $r = Invoke-WebRequest -Uri '%APP_URL%/api/state' -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
    if not errorlevel 1 (
        set "READY=1"
        goto :server_ready
    )
    ping -n 1 -w 500 127.0.0.1 >nul
)

:server_ready
echo.
if "!READY!"=="1" (
    echo [3/3] Server is running! Opening browser...
) else (
    echo [3/3] Server launched. Opening browser...
)

start "" "%APP_URL%"

echo.
echo ========================================================
echo   Smart Print Station is open at: %APP_URL%
echo   - Tip: Double-click start.bat anytime to restart.
echo   - To stop completely, close the "Smart Print Station Server" window.
echo ========================================================
timeout /t 3 /nobreak >nul
exit /b 0
