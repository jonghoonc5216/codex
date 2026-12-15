"""Regression checks for the actual Windows entry points, not just Python module startup."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import pytest
import launcher

ROOT=Path(__file__).resolve().parents[1]

def test_batch_files_are_windows_crlf_ascii():
    for name in ('start.bat','install.bat','find_python.bat'):
        b=(ROOT/name).read_bytes()
        b.decode('ascii')
        assert b'\r\n' in b and b'\n' not in b.replace(b'\r\n',b'')

def test_busy_port_uses_another_port():
    with socket.socket() as occupied:
        occupied.bind(('127.0.0.1',0));occupied.listen()
        port=occupied.getsockname()[1]
        if port>65525:pytest.skip('ephemeral port too near upper limit')
        assert launcher.choose_port(port)!=port

@pytest.mark.skipif(os.name!='nt',reason='cmd.exe regression')
def test_start_batch_from_korean_path_with_spaces(tmp_path):
    folder=tmp_path/'압축 해제 프로그램'/'budget_search';folder.mkdir(parents=True)
    for name in ('start.bat','install.bat','find_python.bat','launcher.py','requirements.txt'):shutil.copy2(ROOT/name,folder/name)
    shutil.copytree(ROOT/'app',folder/'app',ignore=shutil.ignore_patterns('__pycache__'))
    shutil.copytree(ROOT/'templates',folder/'templates')
    env={**os.environ,'BUDGET_PYTHON_EXE':sys.executable,'BUDGET_NO_PAUSE':'1','BUDGET_NO_BROWSER':'1','BUDGET_DATA_DIR':str(tmp_path/'실행 검사 자료')}
    command=f'"{os.environ.get("COMSPEC","cmd.exe")}" /d /s /c ""{folder / "start.bat"}" --check"'
    result=subprocess.run(command,cwd=tmp_path,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=45)
    assert result.returncode==0,result.stdout.decode('utf-8',errors='replace')
    log=(tmp_path/'실행 검사 자료/logs/start.log').read_text(encoding='utf-8')
    assert '실행 사전 검사 통과' in log
    command=f'"{os.environ.get("COMSPEC","cmd.exe")}" /d /s /c ""{folder / "start.bat"}" --port 0"'
    failure=subprocess.run(command,cwd=tmp_path,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=45)
    assert failure.returncode==1
    assert '실행 실패' in (tmp_path/'실행 검사 자료/logs/start.log').read_text(encoding='utf-8')
