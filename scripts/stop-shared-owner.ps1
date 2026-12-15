param([string]$OwnerRoot=(Split-Path (Split-Path $PSScriptRoot -Parent) -Parent))
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path -LiteralPath $OwnerRoot).Path
$taskName='SamAn-G2B-SharedStore-Manual'
$taskRunner=Join-Path $taskRoot 'app/scripts/run-shared-owner.ps1'
$task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($task){if(($task.Actions.Arguments -join ' ').IndexOf($taskRunner,[StringComparison]::OrdinalIgnoreCase) -lt 0){throw '다른 서버의 실행 작업을 중지하지 않습니다.'};if($task.State -eq 'Running'){Stop-ScheduledTask -TaskName $taskName}}
$taskStateFile=Join-Path $taskRoot 'runtime/processes.json'
if(Test-Path -LiteralPath $taskStateFile){
 $taskState=Get-Content -LiteralPath $taskStateFile -Raw|ConvertFrom-Json
 foreach($taskRole in @('owner','tunnel','server')){
  $taskId=$taskState.$taskRole;if(-not $taskId){continue}
  $taskProcess=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$taskId)
  if(-not $taskProcess){continue}
  $taskCorrect=$false
  if($taskRole -eq 'tunnel'){$taskCorrect=$taskProcess.ExecutablePath -eq (Join-Path $taskRoot 'bin/cloudflared.exe') -and $taskProcess.CommandLine -match '--url\s+"?http://127\.0\.0\.1:4191(?:"|\s|$)'}
  else{$taskScript=if($taskRole -eq 'owner'){'start-shared-owner.mjs'}else{'shared-store.mjs'};$taskCorrect=$taskProcess.ExecutablePath -eq (Join-Path $taskRoot 'bin/node.exe') -and $taskProcess.CommandLine -like ('*'+$taskScript+'*')}
  if($taskCorrect){Stop-Process -Id ([int]$taskId) -ErrorAction SilentlyContinue}
 }
}
Write-Output '이 공동 서버만 중지했습니다.'
