@echo off
set "BUDGET_PYTHON="
if defined BUDGET_PYTHON_EXE call :try_python "%BUDGET_PYTHON_EXE%"
if defined BUDGET_PYTHON exit /b 0
if exist "%~dp0.venv\Scripts\python.exe" call :try_python "%~dp0.venv\Scripts\python.exe"
if defined BUDGET_PYTHON exit /b 0
call :try_python python
if defined BUDGET_PYTHON exit /b 0
for /f "delims=" %%P in ('py -3 -c "import sys; print(sys.executable)" 2^>nul') do call :try_python "%%P"
if defined BUDGET_PYTHON exit /b 0
for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do call :try_python "%%~fD\python.exe"
if defined BUDGET_PYTHON exit /b 0
echo Python 3.12 or newer was not found.
echo Install Python, or set BUDGET_PYTHON_EXE to the full python.exe path.
exit /b 1

:try_python
if defined BUDGET_PYTHON exit /b 0
"%~1" -c "import sys; sys.exit(0 if sys.version_info >= (3,12) else 1)" >nul 2>&1
if errorlevel 1 exit /b 0
set "BUDGET_PYTHON=%~1"
exit /b 0
