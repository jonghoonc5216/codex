# -*- mode: python ; coding: utf-8 -*-
"""Windows 콘솔 창을 생성하지 않는 공식 PC 도구 빌드 설정."""
import os,sys
from pathlib import Path
from importlib import metadata

root=Path(SPECPATH).parent
payload=Path(os.environ.get('SAMAN_HELPER_PAYLOAD',root/'.local-release/helper-payload'))
vendor=Path(os.environ.get('SAMAN_HELPER_VENDOR',root/'.local-preview/python-packages'))
sys.path.insert(0,str(vendor))
from PyInstaller.utils.hooks import collect_all

datas=[];binaries=[(str(payload/'node.exe'),'.')];hidden=[]
for library in ['pymupdf','tesserocr','olefile','openpyxl','pypdf','PIL']:
    data,libs,imports=collect_all(library);datas+=data;binaries+=libs;hidden+=imports
for file in (vendor/'tesserocr.libs').glob('*.dll'):binaries.append((str(file),'tesserocr.libs'))
if (vendor/'tesserocr.libs').is_dir():datas.append((str(vendor/'tesserocr.libs'),'tesserocr.libs'))
for file in root.glob('*.mjs'):datas.append((str(file),'app'))
datas.append((str(root/'package.json'),'app'))
for suffix in ['*.mjs','*.py']:
    for file in (root/'scripts').glob(suffix):datas.append((str(file),'app/scripts'))
for name in ['portal-config.json','defaults.json']:datas.append((str(root/'assets'/name),'app/assets'))
datas.extend([(str(payload/'ocr-data'),'ocr-data'),(str(payload/'Node-LICENSE.txt'),'licenses/node'),(str(payload/'SOURCES.txt'),'.'),(str(Path(sys.base_prefix)/'LICENSE.txt'),'licenses/python')])
for distribution in ['PyMuPDF','tesserocr','olefile','openpyxl','pypdf','Pillow','et-xmlfile']:
    info=Path(metadata.distribution(distribution)._path)
    datas.append((str(info),'licenses/'+info.name))
a=Analysis([str(root/'scripts/pc-helper-launcher.py')],pathex=[str(vendor)],binaries=binaries,datas=datas,hiddenimports=hidden)
pyz=PYZ(a.pure)
exe=EXE(pyz,a.scripts,a.binaries,a.datas,[],name='SamAn-PC-Helper',console=False,upx=False,icon=str(root/'assets/saman.ico'))
