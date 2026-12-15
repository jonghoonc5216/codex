"""Windows entry point with persistent logs and readiness-based browser opening."""
import argparse
import importlib
import json
import logging
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import urllib.request
import webbrowser

ROOT=Path(__file__).resolve().parent

def setup_log(action):
    path=Path(os.environ.get('BUDGET_DATA_DIR') or ROOT/'data')/'logs'
    path.mkdir(parents=True,exist_ok=True)
    logfile=path/(action+'.log')
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(message)s',handlers=[logging.FileHandler(logfile,encoding='utf-8'),logging.StreamHandler(sys.stdout)],force=True)
    logging.info('Python: %s / %s',sys.executable,sys.version.split()[0])
    logging.info('프로그램 폴더: %s',ROOT)
    logging.info('진단 로그: %s',logfile)

def dependencies():
    for module in ('fitz','openpyxl'):
        try:importlib.import_module(module)
        except ImportError as exc:raise RuntimeError(f'{module} 패키지를 불러올 수 없습니다. 같은 폴더의 install.bat을 실행하세요.') from exc

def choose_port(preferred):
    if not 1<=preferred<=65535:raise ValueError('포트 번호는 1~65535입니다.')
    for port in range(preferred,min(preferred+11,65536)):
        try:
            with socket.socket() as s:
                if hasattr(socket,'SO_EXCLUSIVEADDRUSE'):s.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
                s.bind(('127.0.0.1',port))
            return port
        except OSError:continue
    raise RuntimeError('사용 가능한 로컬 포트가 없습니다. --port 8100 등 다른 번호로 실행하세요.')

def open_when_ready(url,finished):
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(120):
        if finished.is_set():return
        try:
            with opener.open(url+'/api/state',timeout=1) as response:state=json.load(response)
            if 'keyword_set' in state and 'regions' in state:
                if os.environ.get('BUDGET_NO_BROWSER')!='1':webbrowser.open(url)
                logging.info('준비 완료: %s',url)
                return
        except Exception:pass
        finished.wait(.5)
    logging.error('서버 준비 응답을 확인하지 못했습니다. 위 오류와 로그를 확인하세요.')

def main(argv=None):
    p=argparse.ArgumentParser();p.add_argument('action',choices=['install','start']);p.add_argument('--check',action='store_true');p.add_argument('--port',type=int,default=8000);args=p.parse_args(argv)
    os.chdir(ROOT)
    setup_log(args.action)
    try:
        if sys.version_info<(3,12):raise RuntimeError('Python 3.12 이상이 필요합니다.')
        if args.action=='install':
            command=[sys.executable,'-m','pip','install','-r',str(ROOT/'requirements.txt')]
            with subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,encoding='utf-8',errors='replace',env={**os.environ,'PYTHONIOENCODING':'utf-8'}) as proc:
                for line in proc.stdout:logging.info('%s',line.rstrip())
                code=proc.wait()
            if code:raise RuntimeError(f'패키지 설치 실패 (종료코드 {code}). 위 pip 오류를 확인하세요.')
            dependencies();logging.info('설치 및 필수 패키지 확인 완료');return 0
        dependencies()
        from app import db
        db.init()
        logging.info('자료 저장 폴더: %s',db.DATA)
        if args.check:logging.info('실행 사전 검사 통과');return 0
        port=choose_port(args.port)
        if port!=args.port:logging.info('%s 포트가 사용 중이어서 %s 포트로 실행합니다.',args.port,port)
        url=f'http://127.0.0.1:{port}'
        logging.info('서버 시작: %s (종료: Ctrl+C)',url)
        finished=threading.Event()
        threading.Thread(target=open_when_ready,args=(url,finished),daemon=True).start()
        from app.main import main as serve
        original=sys.argv
        try:
            sys.argv=[str(ROOT/'app/main.py'),'--port',str(port)];serve()
        finally:finished.set();sys.argv=original
        return 0
    except KeyboardInterrupt:logging.info('사용자가 프로그램을 종료했습니다.');return 0
    except Exception:logging.exception('실행 실패');return 1

if __name__=='__main__':sys.exit(main())
