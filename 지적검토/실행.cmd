@echo off
setlocal
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 goto launcher
python app.py
if errorlevel 1 pause
exit /b

:launcher
py -3 app.py
if errorlevel 1 pause
