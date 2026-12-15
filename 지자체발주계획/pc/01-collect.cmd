@echo off
setlocal
if not defined BUDGET_DATA_DIR set "BUDGET_DATA_DIR=%LOCALAPPDATA%\MunicipalBudgetPlan\data"
if not exist "%~dp0BudgetCollect.exe" (
  echo Extract the entire ZIP before starting.
  if not defined BUDGET_NO_PAUSE pause
  exit /b 1
)
pushd "%~dp0"
if errorlevel 1 exit /b 1
"%~dp0BudgetCollect.exe" %*
set "BUDGET_EXIT_CODE=%ERRORLEVEL%"
popd
exit /b %BUDGET_EXIT_CODE%
