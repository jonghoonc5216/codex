param([Parameter(Mandatory=$true)][string]$OwnerRoot)
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path -LiteralPath $OwnerRoot).Path
$taskRuntime=Join-Path $taskRoot 'runtime'
try {
 $taskProcess=Start-Process -FilePath (Join-Path $taskRoot 'bin/node.exe') -ArgumentList ('"'+(Join-Path $taskRoot 'app/scripts/start-shared-owner.mjs')+'"') -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskRuntime 'owner.log') -RedirectStandardError (Join-Path $taskRuntime 'owner-error.log') -PassThru
 $taskProcess.WaitForExit()
 $taskProcess.Refresh()
 [IO.File]::AppendAllText((Join-Path $taskRuntime 'runner.log'),([DateTimeOffset]::Now.ToString('o')+' owner exit '+$taskProcess.ExitCode+[Environment]::NewLine))
 # 관리 프로세스만 외부에서 종료됐을 때 남은 해당 자식만 정리한다.
 foreach($taskChild in @(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$taskProcess.Id))){
  $taskMine=($taskChild.ExecutablePath -eq (Join-Path $taskRoot 'bin/node.exe') -and $taskChild.CommandLine -like ('*'+(Join-Path $taskRoot 'app/scripts/shared-store.mjs')+'*')) -or ($taskChild.ExecutablePath -eq (Join-Path $taskRoot 'bin/cloudflared.exe') -and $taskChild.CommandLine -match '--url\s+"?http://127\.0\.0\.1:4191(?:"|\s|$)')
  if($taskMine){Stop-Process -Id $taskChild.ProcessId -ErrorAction SilentlyContinue}
 }
 exit $taskProcess.ExitCode
} catch {
 [IO.File]::AppendAllText((Join-Path $taskRuntime 'runner.log'),([DateTimeOffset]::Now.ToString('o')+' runner error '+$_.Exception.Message+[Environment]::NewLine))
 exit 1
}
