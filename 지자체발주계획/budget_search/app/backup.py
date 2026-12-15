import zipfile
import sqlite3
import tempfile
import shutil
from pathlib import Path,PureWindowsPath
from contextlib import closing
from . import db,parsers

def backup():
    out=db.DATA/'backups'/('budget_'+db.now().replace(':','-')+'.zip')
    with tempfile.TemporaryDirectory(dir=db.DATA) as td:
        dest=Path(td)/'budget.sqlite3'
        with db.connect() as source,closing(sqlite3.connect(dest)) as target:source.backup(target)
        with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
            z.write(dest,'budget.sqlite3')
            for folder in ('originals','snapshots','staging'):
                base=db.DATA/folder
                if base.exists():
                    for p in base.rglob('*'):
                        if p.is_file():z.write(p,str(p.relative_to(db.DATA)))
    return out

def restore(source,destination):
    dest=Path(destination).resolve()
    if dest.exists() and any(dest.iterdir()):raise ValueError('복원 대상은 비어 있는 새 폴더여야 합니다. 기존 데이터는 덮어쓰지 않습니다.')
    with parsers.safe_zip(source) as z:
        if 'budget.sqlite3' not in z.namelist():raise ValueError('DB가 없는 백업')
        dest.mkdir(parents=True,exist_ok=True);z.extractall(dest)
    # All document paths are rebased; backups are portable between machines.
    with closing(sqlite3.connect(dest/'budget.sqlite3')) as c:
        for did,path in c.execute('SELECT id,local_path FROM documents').fetchall():
            c.execute('UPDATE documents SET local_path=? WHERE id=?',(str(dest/'originals'/PureWindowsPath(path).name),did))
        import json
        for tid,cp in c.execute('SELECT id,checkpoint FROM job_tasks').fetchall():
            obj=json.loads(cp)
            for f in obj.get('files',[]):
                if f.get('staging'):f['staging']=str(dest/'staging'/PureWindowsPath(f['staging']).name)
            c.execute('UPDATE job_tasks SET checkpoint=? WHERE id=?',(json.dumps(obj,ensure_ascii=False),tid))
        c.commit()
    return dest

if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('action',choices=['create','restore']);p.add_argument('source',nargs='?');p.add_argument('destination',nargs='?');a=p.parse_args()
    if a.action=='create':
        db.init()
        print(backup())
    elif not a.source or not a.destination:p.error('restore SOURCE.zip NEW_EMPTY_FOLDER')
    else:print(restore(a.source,a.destination))
