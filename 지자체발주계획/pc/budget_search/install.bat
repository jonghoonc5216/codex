@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0find_python.bat"
if errorlevel 1 goto failed
"%BUDGET_PYTHON%" -X utf8 "%~dp0launcher.py" install %*
if errorlevel 1 goto failed
echo.
echo Installation complete. Run start.bat.
if not defined BUDGET_NO_PAUSE pause
exit /b 0
:failed
echo.
echo Installation failed. See the message above and data\logs\install.log.
if not defined BUDGET_NO_PAUSE pause
exit /b 1
