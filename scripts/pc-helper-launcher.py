import os,sys,json,subprocess,runpy,urllib.request,webbrowser,ctypes
from pathlib import Path
from pc_helper_registration import install_launch_link,open_browser_requested
from pc_helper_stdio import configure_stdio
configure_stdio(worker=len(sys.argv)>1 and sys.argv[1]=='--worker')
# 정적 가져오기는 단일 실행파일에 문서·OCR 라이브러리를 포함하기 위한 것이다.
import fitz,tesserocr,olefile,openpyxl,pypdf
from PIL import Image
ROOT=Path(getattr(sys,'_MEIPASS',Path(__file__).resolve().parent.parent))
APP=ROOT/'app' if getattr(sys,'frozen',False) else ROOT
if len(sys.argv)>2 and sys.argv[1]=='--worker':
 sys.path.insert(0,str(APP/'scripts'));os.chdir(ROOT);mode=sys.argv[2]
 target={'document':'review-extract.py','experience':'experience-read.py','export':'review-export-openpyxl.py'}[mode]
 sys.argv=[str(APP/'scripts'/target)]+sys.argv[3:];runpy.run_path(sys.argv[0],run_name='__main__');sys.exit(0)
def main():
 open_browser=open_browser_requested(sys.argv[1:])
 state=Path(os.environ.get('LOCALAPPDATA',str(Path.home())))/'SamAn'/'WorkspaceHelper';state.mkdir(parents=True,exist_ok=True)
 if os.name=='nt' and getattr(sys,'frozen',False):install_launch_link(sys.executable,state.parents[1])
 try:
  with urllib.request.urlopen('http://127.0.0.1:4186/health',timeout=1) as r:
   if json.loads(r.read()).get('app')=='saman-pc-helper':
    if open_browser:webbrowser.open('https://jonghoonc5216.github.io/codex/')
    return
 except Exception:pass
 env=os.environ.copy();env['SAMAN_PROCESSOR_COMMAND']=json.dumps([sys.executable,'--worker'] if getattr(sys,'frozen',False) else [sys.executable,str(Path(__file__).resolve()),'--worker']);env['SAMAN_OCR_DATA']=str(ROOT/'ocr-data');env['PYTHONIOENCODING']='utf-8'
 node=ROOT/'node.exe' if getattr(sys,'frozen',False) else Path(os.environ['SAMAN_NODE'])
 with open(state/'helper.log','a',encoding='utf-8') as log:
  child=subprocess.Popen([str(node),str(APP/'scripts/pc-helper.mjs')],cwd=str(ROOT),env=env,stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=0x08000000 if os.name=='nt' else 0)
  if open_browser:webbrowser.open('https://jonghoonc5216.github.io/codex/')
  child.wait()
try:main()
except Exception as e:
 if os.name=='nt':ctypes.windll.user32.MessageBoxW(0,'PC 실행 도구를 시작하지 못했습니다. '+str(e),'삼안 PC 실행 도구',16)
 else:raise
