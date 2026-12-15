@echo off
setlocal
if not defined BUDGET_DATA_DIR set "BUDGET_DATA_DIR=%LOCALAPPDATA%\MunicipalBudgetPlan\data"
set "BUDGET_ORGANIZE_VENV=%LOCALAPPDATA%\MunicipalBudgetPlan\python"
set "BUDGET_PAUSE_AFTER_FAILURE=%BUDGET_NO_PAUSE%"
set "BUDGET_NO_PAUSE=1"

if defined BUDGET_PYTHON_EXE goto dependencies
if exist "%BUDGET_ORGANIZE_VENV%\Scripts\python.exe" goto select_environment
call "%~dp0budget_search\find_python.bat"
if errorlevel 1 goto failed
"%BUDGET_PYTHON%" -m venv "%BUDGET_ORGANIZE_VENV%"
if errorlevel 1 goto failed

:select_environment
set "BUDGET_PYTHON_EXE=%BUDGET_ORGANIZE_VENV%\Scripts\python.exe"

:dependencies
"%BUDGET_PYTHON_EXE%" -c "import fitz, openpyxl" >nul 2>&1
if not errorlevel 1 goto launch
call "%~dp0budget_search\install.bat"
if errorlevel 1 goto failed

:launch
call "%~dp0budget_search\start.bat" %*
if errorlevel 1 goto failed
exit /b 0

:failed
echo Verify Python 3.12 or newer and see the messages above.
echo Data directory: "%BUDGET_DATA_DIR%"
if not defined BUDGET_PAUSE_AFTER_FAILURE pause
exit /b 1
