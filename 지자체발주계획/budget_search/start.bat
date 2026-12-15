@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0find_python.bat"
if errorlevel 1 goto failed
"%BUDGET_PYTHON%" -X utf8 "%~dp0launcher.py" start %*
if errorlevel 1 goto failed
exit /b 0
:failed
echo.
echo Startup failed. See the message above and data\logs\start.log.
if not defined BUDGET_NO_PAUSE pause
exit /b 1
