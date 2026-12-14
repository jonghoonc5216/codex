"""사용자 계정에 웹 실행 연결만 등록한다. 자동 시작·바탕화면 항목은 만들지 않는다."""
import hashlib,os,shutil
from pathlib import Path

SCHEME='saman-pc-helper'
LAUNCH_URL=SCHEME+'://start'

def open_browser_requested(args):
    args=list(args)
    if not args:return True
    if args==['--no-browser']:return False
    if args and args[0]=='--no-browser':args=args[1:]
    if len(args)==1 and args[0].lower() in [LAUNCH_URL,LAUNCH_URL+'/']:return False
    raise ValueError('PC 도구 실행 주소를 확인하세요. 지원하는 주소는 '+LAUNCH_URL+' 입니다.')

def digest(path):
    with Path(path).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()

def install_launch_link(executable,local_app_data,registry=None):
    if registry is None:import winreg as registry
    executable=Path(executable).resolve(strict=True)
    folder=Path(local_app_data).resolve()/'SamAn'/'WorkspaceHelper';folder.mkdir(parents=True,exist_ok=True)
    target=folder/'SamAn-PC-Helper.exe'
    if executable!=target and (not target.exists() or digest(target)!=digest(executable)):
        temporary=folder/('SamAn-PC-Helper.new-'+str(os.getpid()))
        try:shutil.copyfile(executable,temporary);os.replace(temporary,target)
        finally:
            if temporary.exists():temporary.unlink()
    values=[('',None,'URL:삼안 PC 실행 도구'),('','URL Protocol',''),('DefaultIcon',None,'"'+str(target)+'",0'),('shell\\open\\command',None,'"'+str(target)+'" --no-browser "%1"')]
    for suffix,name,value in values:
        key='Software\\Classes\\'+SCHEME+('\\'+suffix if suffix else '')
        with registry.CreateKeyEx(registry.HKEY_CURRENT_USER,key,0,registry.KEY_WRITE) as handle:
            registry.SetValueEx(handle,name,0,registry.REG_SZ,value)
    return target
