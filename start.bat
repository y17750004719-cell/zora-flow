@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

:: ============================================================
:: Zora Windows 启动脚本
:: ============================================================
:: 功能：检查环境、准备本地数据、启动开发服务器
:: 要求：Node.js >= 22, pnpm >= 10
:: ============================================================

echo.
echo ========================================
echo   Zora 开发环境启动器
echo ========================================
echo.

:: 检查 Node.js
echo [1/8] 检查 Node.js...
node --version >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 Node.js
    echo 请安装 Node.js ^>= 22: https://nodejs.org/
    pause
    exit /b 1
)

for /f "tokens=1" %%v in ('node --version') do set NODE_VERSION=%%v
echo     已安装: %NODE_VERSION%

:: 检查 pnpm
echo [2/8] 检查 pnpm...
call pnpm.cmd --version >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 pnpm
    echo 请运行: npm install -g pnpm
    pause
    exit /b 1
)

for /f "tokens=1" %%v in ('pnpm --version') do set PNPM_VERSION=%%v
echo     已安装: %PNPM_VERSION%

cd /d "%~dp0"
if not defined ZORA_NO_WATCH set "ZORA_NO_WATCH=1"
if not exist "data\storage\project-assets" mkdir "data\storage\project-assets"
echo     数据保存在项目 data/ 目录

:: 检查环境配置
echo [4/6] 检查环境配置...
if not exist ".env.local" (
    echo [错误] 未找到 .env.local 文件
    echo.
    echo 请执行以下步骤:
    echo   1. 复制 .env.example 为 .env.local
    echo   2. 编辑 .env.local 填写必需的配置
    echo.
    echo 快速命令:
    echo   copy .env.example .env.local
    echo   notepad .env.local
    pause
    exit /b 1
)
echo     .env.local 存在

:: 检查依赖
echo [5/6] 检查项目依赖...
if not exist "node_modules" (
    echo [警告] 未找到 node_modules
    echo 请先运行: pnpm install
    pause
    exit /b 1
)
echo     依赖已安装

:: 检查端口占用
echo [6/6] 检查端口占用...
set PORT_ERROR=0

netstat -ano | findstr ":3000" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [警告] 端口 3000 已被占用
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3000" ^| findstr "LISTENING"') do (
        echo     PID: %%a
        for /f "tokens=1" %%b in ('tasklist /FI "PID eq %%a" /FO TABLE /NH') do echo     进程: %%b
    )
    set PORT_ERROR=1
)

netstat -ano | findstr ":3001" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [警告] 端口 3001 已被占用
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING"') do (
        echo     PID: %%a
        for /f "tokens=1" %%b in ('tasklist /FI "PID eq %%a" /FO TABLE /NH') do echo     进程: %%b
    )
    set PORT_ERROR=1
)

if !PORT_ERROR! equ 1 (
    echo.
    echo [错误] 端口被占用，请先停止占用进程
    echo 可以使用 stop.bat 尝试停止之前的 Zora 进程
    echo 或手动运行: taskkill /PID ^<PID^> /F
    pause
    exit /b 1
)
echo     端口 3000 和 3001 可用

:: 启动开发服务器
echo.
echo ========================================
echo   启动开发服务器...
echo ========================================
echo.
echo 服务将在新窗口中启动:
echo   - Web:    http://localhost:3000
echo   - API:    http://localhost:3001
echo   - Worker: 后台任务处理
echo.
echo 按 Ctrl+C 可以停止服务
echo 或直接关闭新打开的窗口
echo.

:: 在新窗口中启动
start "Zora Dev Server" cmd /k "pnpm dev"

:: 等待服务启动
echo 等待服务启动...
timeout /t 5 /nobreak >nul

:: 打开浏览器
echo 正在打开浏览器...
start http://localhost:3000

echo.
echo ========================================
echo   启动完成！
echo ========================================
echo.
echo 前端: http://localhost:3000
echo 后端: http://localhost:3001
echo.
echo 提示:
echo   - 开发服务器在独立窗口运行
echo   - 查看该窗口的日志了解运行状态
echo   - 关闭该窗口或按 Ctrl+C 停止服务
echo   - 或使用 stop.bat 停止所有服务
echo.
pause
