param([string]$OwnerRoot=(Split-Path (Split-Path $PSScriptRoot -Parent) -Parent))
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path -LiteralPath $OwnerRoot).Path
$taskName='SamAn-G2B-SharedStore-Manual'
$taskRunner=Join-Path $taskRoot 'app/scripts/run-shared-owner.ps1'
foreach($taskFile in @($taskRunner,(Join-Path $taskRoot 'bin/node.exe'),(Join-Path $taskRoot 'app/scripts/start-shared-owner.mjs'))){if(-not(Test-Path -LiteralPath $taskFile)){throw '공동 서버 실행 파일이 없습니다.'}}
$linkInstaller=Join-Path $taskRoot 'app/scripts/register-shared-owner-link.ps1'
if(Test-Path -LiteralPath $linkInstaller){& $linkInstaller -OwnerRoot $taskRoot | Out-Null}
$taskExisting=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($taskExisting){
 if(($taskExisting.Actions.Arguments -join ' ').IndexOf($taskRunner,[StringComparison]::OrdinalIgnoreCase) -lt 0){throw '같은 이름의 다른 실행 작업을 덮어쓰지 않습니다.'}
 if($taskExisting.State -eq 'Running'){Write-Output '공동 서버가 이미 실행 중입니다.';exit 0}
}
$taskPowerShell=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$taskArguments='-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$taskRunner+'" -OwnerRoot "'+$taskRoot+'"'
$taskAction=New-ScheduledTaskAction -Execute $taskPowerShell -Argument $taskArguments -WorkingDirectory $taskRoot
$taskPrincipal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$taskSettings=New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
# Trigger를 지정하지 않는다. Windows 부팅·로그온 때는 실행하지 않고 사용자가 켤 때만 시작한다.
Register-ScheduledTask -TaskName $taskName -Action $taskAction -Principal $taskPrincipal -Settings $taskSettings -Description '나라장터 공동 저장 서버 수동 실행 전용. 부팅·로그온 자동 실행 없음.' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Output '공동 서버 시작을 요청했습니다. 기존 웹주소 연결 반영까지 잠시 기다려 주세요.'
