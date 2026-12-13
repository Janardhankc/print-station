@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Smart Print Station - Setup

echo ========================================================
echo          Smart Print Station - Windows Setup
echo ========================================================
echo.

REM 1. Check Node.js installation
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed on this computer.
    echo Please download and install Node.js 20 LTS or newer from:
    echo   https://nodejs.org/
    echo.
    echo After installing Node.js, double-click setup.bat again.
    pause
    exit /b 1
)

for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
echo [OK] Found Node.js %NODE_VER%

for /f "tokens=1 delims=." %%m in ("%NODE_VER:v=%") do set "NODE_MAJOR=%%m"
if %NODE_MAJOR% LSS 20 (
    echo [WARNING] Node.js 20 or newer is recommended. Detected %NODE_VER%.
    echo Please upgrade from https://nodejs.org/ if you see errors.
    echo.
)

REM 2. Install npm dependencies (if any are defined in package.json)
where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm was not found. Please reinstall Node.js from https://nodejs.org/
    pause
    exit /b 1
)

echo.
echo [1/4] Checking and installing dependencies...
call npm install
if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and try again.
    pause
    exit /b 1
)
echo [OK] Dependencies ready.

REM 3. Create .env from .env.example if missing
echo.
echo [2/4] Checking environment configuration...
if not exist ".env" (
    if exist ".env.example" (
        copy /Y ".env.example" ".env" >nul
        echo [OK] Created .env from .env.example.
        echo      (Optional: edit .env later to add WhatsApp Cloud API tokens.)
    ) else (
        echo [INFO] No .env.example found; skipping .env creation.
    )
) else (
    echo [OK] Existing .env file kept unchanged.
)

REM 4. Ensure local print spool directory exists
echo.
echo [3/4] Preparing local print spool folders...
if not exist "%TEMP%\chittidukan-print-spool\uploads" (
    mkdir "%TEMP%\chittidukan-print-spool\uploads" >nul 2>nul
)
echo [OK] Spool folder ready: %TEMP%\chittidukan-print-spool\uploads

REM 5. Verify server and client syntax
echo.
echo [4/4] Verifying Smart Print Station files...
node --check server.mjs
if errorlevel 1 (
    echo [ERROR] server.mjs failed syntax check.
    pause
    exit /b 1
)
node --check public\app.js
if errorlevel 1 (
    echo [ERROR] public\app.js failed syntax check.
    pause
    exit /b 1
)
echo [OK] All files verified.

echo.
echo ========================================================
echo   Setup Complete!
echo   Double-click "start.bat" to launch Smart Print Station.
echo ========================================================
echo.
pause
exit /b 0
