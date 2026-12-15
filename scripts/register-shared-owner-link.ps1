param([string]$OwnerRoot=(Split-Path (Split-Path $PSScriptRoot -Parent) -Parent))
$ErrorActionPreference='Stop'
$ownerFolder=(Resolve-Path -LiteralPath $OwnerRoot).Path
$launcherFile=Join-Path $ownerFolder 'app/scripts/shared-owner-launch.vbs'
foreach($requiredFile in @($launcherFile,(Join-Path $ownerFolder 'app/scripts/start-shared-owner.ps1'),(Join-Path $ownerFolder 'data/participation.sqlite'))){
 if(-not(Test-Path -LiteralPath $requiredFile)){throw '공동저장소가 설치된 관리자 PC에서만 실행 연결을 등록할 수 있습니다.'}
}
$protocolKey='HKCU:\Software\Classes\saman-shared-store'
$commandKey=Join-Path $protocolKey 'shell\open\command'
$scriptHost=Join-Path $env:SystemRoot 'System32/wscript.exe'
$launchCommand='"'+$scriptHost+'" //B //Nologo "'+$launcherFile+'" "%1"'
if(Test-Path -LiteralPath $commandKey){
 $existingCommand=(Get-Item -LiteralPath $commandKey).GetValue('')
 if($existingCommand -and $existingCommand -ne $launchCommand){throw '다른 위치의 공동저장소 실행 연결이 등록되어 있습니다. 기존 연결을 확인하세요.'}
}
New-Item -Path $protocolKey -Force | Out-Null
Set-Item -LiteralPath $protocolKey -Value 'URL:삼안 공동저장소 실행'
New-ItemProperty -LiteralPath $protocolKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-Item -Path $commandKey -Force | Out-Null
Set-Item -LiteralPath $commandKey -Value $launchCommand
Write-Output '관리자 PC의 공동저장소 실행 버튼 연결을 등록했습니다. 자동실행은 설정하지 않았습니다.'
