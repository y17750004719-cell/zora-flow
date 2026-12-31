@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo [1/8] Checking Node.js...
node --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js was not found. Install Node.js ^>= 22: https://nodejs.org/
    pause
    exit /b 1
)
for /f "tokens=1" %%v in ('node --version') do set NODE_VERSION=%%v
echo     Installed: %NODE_VERSION%

echo [2/8] Checking pnpm...
call pnpm.cmd --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] pnpm was not found. Run: npm install -g pnpm
    pause
    exit /b 1
)
for /f "tokens=1" %%v in ('pnpm.cmd --version') do set PNPM_VERSION=%%v
echo     Installed: %PNPM_VERSION%

echo [3/8] Preparing local data...
cd /d "%~dp0"
if not defined ZORA_NO_WATCH set "ZORA_NO_WATCH=1"
if not exist "data\storage\project-assets" mkdir "data\storage\project-assets"
echo     Data is stored in the project data/ directory

echo [4/8] Checking environment configuration...
if not exist ".env.local" (
    echo [ERROR] .env.local was not found
    echo Copy .env.example to .env.local and edit the required configuration:
    echo   copy .env.example .env.local
    echo   notepad .env.local
    pause
    exit /b 1
)
echo     .env.local exists

echo [5/8] Checking project dependencies...
if not exist "node_modules" (
    echo [WARNING] node_modules was not found. Run: pnpm install
    pause
    exit /b 1
)
echo     Dependencies are installed

echo [6/8] Building @zora/shared...
call pnpm.cmd --filter @zora/shared build
if errorlevel 1 (
    echo [ERROR] Failed to build @zora/shared. Fix the error above and try again.
    pause
    exit /b 1
)
echo     @zora/shared built

echo [7/8] Checking OpenPencil bundle...
if not exist "integrations\open-pencil\dist\index.html" if not defined ZORA_OPEN_PENCIL_DIR if not "!ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL!"=="1" (
    if exist "integrations\open-pencil\release.json" if exist "integrations\open-pencil\scripts\install-bundle.mjs" (
        node integrations\open-pencil\scripts\install-bundle.mjs --check-auto
        if not errorlevel 1 (
            echo     OpenPencil bundle missing; downloading verified release bundle...
            node integrations\open-pencil\scripts\install-bundle.mjs --auto
            if errorlevel 1 (
                echo [WARNING] OpenPencil auto-install failed. See the error above.
                echo     Continuing to start Zora main services.
                echo     Retry manually later with: pnpm open-pencil:install
            )
        )
    )
)

echo     Checking PhotoCraft bundle...
if not exist "integrations\photocraft\dist\index.html" if not defined ZORA_PHOTOCRAFT_DIR if not "!ZORA_SKIP_PHOTOCRAFT_AUTO_INSTALL!"=="1" (
    if exist "integrations\photocraft\release.json" if exist "integrations\photocraft\scripts\install-bundle.mjs" (
        node integrations\photocraft\scripts\install-bundle.mjs --check-auto
        if not errorlevel 1 (
            start "Zora PhotoCraft installer" /b node integrations\photocraft\scripts\install-bundle.mjs --auto
            if errorlevel 1 echo [WARNING] PhotoCraft installer could not start. Retry with: pnpm photocraft:install
        )
    )
)

echo [8/8] Checking port availability...
set PORT_ERROR=0
for %%p in (3000 3001) do (
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr /R /C:":%%p " ^| findstr "LISTENING"') do (
        echo [WARNING] Port %%p is in use by PID %%a
        for /f "tokens=1" %%b in ('tasklist /FI "PID eq %%a" /FO TABLE /NH') do echo     Process: %%b
        set PORT_ERROR=1
    )
)
if !PORT_ERROR! equ 1 (
    echo [ERROR] A port is in use. Stop the process first.
    echo Use stop.bat to stop previous Zora processes, or run taskkill /PID ^<PID^> /F
    pause
    exit /b 1
)
echo     Ports 3000 and 3001 are available

echo Starting the development server in a new window...
where powershell >nul 2>&1
if errorlevel 1 (
    start "Zora Dev Server" cmd /k "chcp 65001 >nul && pnpm.cmd dev"
) else (
    start "Zora Dev Server" cmd /k "chcp 65001 >nul && powershell -NoProfile -ExecutionPolicy Bypass -File scripts\win-run-dev.ps1"
)
echo Waiting for startup...
timeout /t 5 /nobreak >nul
echo Opening the browser...
start http://localhost:3000
echo Web: http://localhost:3000
echo API: http://localhost:3001
echo Close the server window, press Ctrl+C, or use stop.bat to stop services.
pause
