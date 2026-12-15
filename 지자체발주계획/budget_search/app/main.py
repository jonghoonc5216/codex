"""Budget search UI and API. Defaults to a loopback-only server."""
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
from urllib.parse import urlsplit,parse_qs
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from base64 import b64encode
from collections import deque
from math import ceil
import json
import os
import secrets
import threading
import time
import uuid
import io
import csv
import re
import mimetypes
from . import db,services,jobs,collectors,exporter,backup,publication,registry,parsers

TOKEN=secrets.token_urlsafe(32)

class WebLogin:
    failure_limit = 5
    window_seconds = 60

    def __init__(self, username, password):
        self.expected = b'Basic ' + b64encode(f'{username}:{password}'.encode('ascii'))
        self.failures = deque()
        self.lock = threading.Lock()

    def check(self, authorization):
        if not authorization:
            return 401, 0
        with self.lock:
            now = time.monotonic()
            while self.failures and now - self.failures[0] >= self.window_seconds:
                self.failures.popleft()
            if len(self.failures) >= self.failure_limit:
                return 429, ceil(self.window_seconds - (now - self.failures[0]))
            if secrets.compare_digest(authorization.encode('latin-1'), self.expected):
                return 200, 0
            self.failures.append(now)
            return 401, 0


def import_agencies(rs):
    imported=0
    with db.connect() as c:
        for r in rs:
            name=str(r.get('name','')).strip();region=str(r.get('region_code','')).strip();kind=r.get('type','기초')
            if not name or region not in db.REGIONS or kind not in ('광역','기초'):raise ValueError('name, 17개 region_code, type(광역/기초)가 필요합니다. 행정시/일반구는 별도 기관으로 등록하지 마세요.')
            code=str(r.get('official_code','') or '').strip() or None
            aid=str(r.get('id') or ('official-'+code if code else 'manual-'+uuid.uuid4().hex))
            before=c.execute('SELECT * FROM agencies WHERE id=?',(aid,)).fetchone()
            c.execute('INSERT INTO agencies(id,official_code,name,region_code,type,budget_url,homepage_url,adapter,source,verified_at,memo) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET official_code=excluded.official_code,name=excluded.name,region_code=excluded.region_code,type=excluded.type,budget_url=excluded.budget_url,homepage_url=excluded.homepage_url,adapter=excluded.adapter,source=excluded.source,verified_at=excluded.verified_at,memo=excluded.memo',
              (aid,code,name,region,kind,r.get('budget_url','') or '',r.get('homepage_url','') or '',r.get('adapter','generic') or 'generic',r.get('source','사용자 등록') or '',r.get('verified_at'),r.get('memo','') or ''))
            db.audit(c,'기관등록수정',aid,dict(before) if before else None,r);imported+=1
    return {'imported':imported}

class Handler(BaseHTTPRequestHandler):
    server_version='BudgetSearch/1.0'
    def log_message(self,fmt,*args):
        # Request URLs can contain evidence links, so avoid raw request logging.
        pass
    def send(self,status,data,ctype='application/json; charset=utf-8',filename=None):
        if not isinstance(data,bytes):data=db.dumps(data).encode('utf-8')
        self.send_response(status);self.send_header('Content-Type',ctype);self.send_header('Content-Length',str(len(data)))
        self.send_header('X-Content-Type-Options','nosniff');self.send_header('Cache-Control','no-store')
        self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; frame-src 'self'; object-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        if filename:
            from urllib.parse import quote
            self.send_header('Content-Disposition',"attachment; filename*=UTF-8''"+quote(filename))
        self.end_headers();self.wfile.write(data)
    def body(self):
        length=int(self.headers.get('Content-Length','0'))
        limit=500*1024*1024 if 'multipart/form-data' in self.headers.get('Content-Type','') else 4*1024*1024
        if length<1 or length>limit:raise ValueError('요청 크기 제한 (업로드 전체 500MB / JSON 4MB)')
        b=self.rfile.read(length)
        if len(b)!=length:raise ValueError('불완전한 업로드')
        if 'multipart/form-data' in self.headers.get('Content-Type',''):
            msg=BytesParser(policy=default).parsebytes(('Content-Type: '+self.headers['Content-Type']+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+b)
            fields={};files=[]
            for part in msg.iter_parts():
                name=part.get_param('name',header='content-disposition');filename=part.get_filename();raw=part.get_payload(decode=True) or b''
                if filename:files.append((filename,raw))
                else:fields[name]=raw.decode('utf-8')
            return fields,files
        return json.loads(b)
    def do_GET(self):self.dispatch('GET')
    def do_POST(self):self.dispatch('POST')
    def do_PATCH(self):self.dispatch('PATCH')
    def dispatch(self,method):
        try:self.route(method)
        except (ValueError,KeyError,TypeError,json.JSONDecodeError) as e:self.send(400,{'error':str(e)})
        except BrokenPipeError:pass
        except Exception as e:
            with db.connect() as c:db.audit(c,'서버오류','',None,{'type':type(e).__name__,'message':str(e)})
            self.send(500,{'error':str(e)})
    def route(self,method):
        parsed=urlsplit(self.path);path=parsed.path;q=parse_qs(parsed.query)
        if method=='GET' and path=='/healthz':
            return self.send(200,{'ok':True})
        host=self.headers.get('Host','').lower()
        allowed_hosts={f'127.0.0.1:{self.server.server_port}',f'localhost:{self.server.server_port}'}
        public_host=getattr(self.server,'web_host',None)
        if public_host:
            allowed_hosts.update((public_host,f'{public_host}:443'))
        if host not in allowed_hosts:
            return self.send(403,{'error':'등록된 호스트만 허용'})
        web_login=getattr(self.server,'web_login',None)
        if web_login:
            status,retry_after=web_login.check(self.headers.get('Authorization',''))
            if status!=200:
                self.close_connection=True
                self.send_response(status)
                if retry_after:
                    self.send_header('Retry-After',str(retry_after))
                else:
                    self.send_header('WWW-Authenticate','Basic realm="Budget Search", charset="UTF-8"')
                self.send_header('Cache-Control','no-store')
                self.send_header('Content-Length','0')
                self.end_headers()
                return
        if method!='GET':
            if self.headers.get('X-Budget-Token')!=TOKEN:return self.send(403,{'error':'요청 토큰 불일치. 화면을 새로고침하세요.'})
            origin=self.headers.get('Origin')
            if origin and origin not in (f'http://127.0.0.1:{self.server.server_port}',f'http://localhost:{self.server.server_port}',getattr(self.server,'web_origin',None)):
                return self.send(403,{'error':'외부 출처 요청 차단'})
        if method=='GET' and (path=='/' or path.startswith('/static/')):
            f=db.ROOT/'app'/'static'/('index.html' if path=='/' else path.removeprefix('/static/'))
            if not f.resolve().is_relative_to((db.ROOT/'app'/'static').resolve()) or not f.is_file():return self.send(404,{'error':'파일 없음'})
            return self.send(200,f.read_bytes(),mimetypes.guess_type(f.name)[0] or 'application/octet-stream')
        if method=='GET' and path=='/api/state':
            with db.connect() as c:
                agencies=db.rows(c,'SELECT * FROM agencies ORDER BY region_code,type,name')
                checks=db.rows(c,'SELECT p.*,e.agency_id,e.fiscal_year,e.budget_type,e.revision_no,e.approval_status FROM publication_checks p JOIN budget_editions e ON e.id=p.edition_id')
                for check in checks:
                    files=json.loads(check.pop('candidates'));check['candidate_count']=len(files)
                    check['image_excluded_count']=sum(f.get('collection_policy',{}).get('kind')=='image' for f in files)
                for agency in agencies:
                    agency['official_link']=publication.official_link(agency,[check for check in checks if check['agency_id']==agency['id']])
                editions=db.rows(c,"""WITH counts AS (SELECT edition_id,count(*) file_count,sum(parse_status='분석완료') parsed_count,sum(parse_status='부분분석') partial_count,sum(parse_status LIKE '분석제외%') excluded_count,sum(parse_status='분석오류') error_count FROM documents WHERE latest=1 GROUP BY edition_id)
                SELECT e.*,a.name,a.region_code,coalesce(d.file_count,0) file_count,coalesce(d.parsed_count,0) parsed_count,coalesce(d.partial_count,0) partial_count,coalesce(d.excluded_count,0) excluded_count,coalesce(d.error_count,0) error_count FROM budget_editions e JOIN agencies a ON a.id=e.agency_id LEFT JOIN counts d ON d.edition_id=e.id ORDER BY e.id DESC""")
                docs=db.rows(c,'SELECT d.*,a.name agency,e.fiscal_year,e.budget_type,e.revision_no,e.approval_status FROM documents d JOIN budget_editions e ON e.id=d.edition_id JOIN agencies a ON a.id=e.agency_id ORDER BY d.id DESC LIMIT 500')
                for d in docs:d.pop('local_path',None)
                return self.send(200,{'token':TOKEN,'regions':{**db.REGIONS,'JG':'전남·광주(통합)'},'registry':registry.public_metadata(),'publication_checks':checks,'budget_page_checks':db.rows(c,'SELECT * FROM budget_page_checks'),'task_states':jobs.progress_states(c),'agencies':agencies,'editions':editions,'documents':docs,'keyword_set':dict(c.execute('SELECT * FROM keyword_sets WHERE id=1').fetchone()),'keywords':db.rows(c,'SELECT * FROM keywords WHERE set_id=1'),'runs':db.rows(c,'SELECT * FROM search_runs ORDER BY id DESC LIMIT 100'),'jobs':db.rows(c,'SELECT * FROM jobs ORDER BY id DESC LIMIT 100'),'data_dir':str(db.DATA)})
        if method=='POST' and path in ('/api/jobs/publication','/api/jobs/inspection'):
            p=self.body();services.require_scope(p)
            with db.connect() as c:valid={r['id'] for r in db.rows(c,'SELECT id FROM agencies WHERE active=1')}
            ids=list(dict.fromkeys(p.get('agency_ids',[])))
            if not ids or any(aid not in valid for aid in ids):raise ValueError('활성 기관을 선택하세요.')
            return self.send(202,jobs.create('inspection' if path.endswith('/inspection') else 'publication',p,[{'agency_id':aid} for aid in ids]))
        if method=='POST' and path=='/api/publication/collect':
            return self.send(202,publication.collect_selected(self.body()))
        if method=='GET' and path=='/api/agencies':
            with db.connect() as c:return self.send(200,db.rows(c,'SELECT * FROM agencies ORDER BY region_code,name'))
        if method=='POST' and path=='/api/agencies':return self.send(200,import_agencies([self.body()]))
        if method=='PATCH' and re.fullmatch(r'/api/agencies/[^/]+',path):
            aid=path.split('/')[-1];p=self.body()
            with db.connect() as c:
                before=c.execute('SELECT * FROM agencies WHERE id=?',(aid,)).fetchone()
                if not before:raise ValueError('기관 없음')
                for key in ('name','homepage_url','budget_url','adapter','source','memo','active','verified_at'):
                    if key in p:c.execute(f'UPDATE agencies SET {key}=? WHERE id=?',(p[key],aid))
                db.audit(c,'기관수정',aid,dict(before),p)
            return self.send(200,{'ok':True})
        if method=='POST' and path=='/api/agencies/import':
            fields,files=self.body()
            if not files:raise ValueError('CSV/XLSX 파일 필요')
            name,b=files[0]
            if name.lower().endswith('.csv'):rs=list(csv.DictReader(io.StringIO(b.decode('utf-8-sig'))))
            else:
                from openpyxl import load_workbook
                w=load_workbook(io.BytesIO(b),read_only=True,data_only=True);v=list(w.active.values);w.close();rs=[dict(zip(v[0],r)) for r in v[1:] if any(r)]
            return self.send(200,import_agencies(rs))
        if method=='POST' and path=='/api/agencies/lofin':return self.send(200,collectors.lo_fin_import(int(self.body().get('fiscal_year',2027))))
        if method=='POST' and path=='/api/discover':
            p=self.body()
            with db.connect() as c:
                a=c.execute('SELECT * FROM agencies WHERE id=?',(p['agency_id'],)).fetchone()
                if not a:raise ValueError('기관 없음')
            try:
                discovered=collectors.discover(dict(a),p)
                with db.connect() as c:
                    eid=services.edition(c,p)
                    count=c.execute('SELECT count(*) FROM documents WHERE edition_id=? AND latest=1',(eid,)).fetchone()[0]
                    if not count:
                        c.execute('UPDATE budget_editions SET collection_status=?,checked_at=?,error=? WHERE id=?',('공개·미수집' if discovered['candidates'] else '미확인',db.now(),'',eid))
                    db.audit(c,'목록확인',eid,None,{'snapshot':discovered['snapshot'],'candidates':len(discovered['candidates']),'verified_scope':discovered['verified_scope']})
                return self.send(200,discovered)
            except Exception as e:
                with db.connect() as c:
                    eid=services.edition(c,p);c.execute('UPDATE budget_editions SET collection_status=CASE WHEN collection_status=\'수집완료\' THEN collection_status ELSE \'수집오류\' END,error=?,checked_at=? WHERE id=?',(str(e),db.now(),eid))
                raise
        if method=='POST' and path=='/api/documents/upload':
            fields,files=self.body();p=json.loads(fields['metadata']);services.require_scope(p)
            if not files:raise ValueError('업로드 파일 없음')
            staging=db.DATA/'staging';staging.mkdir(exist_ok=True);fs=[]
            for filename,b in files:
                if len(b)>parsers.MAX_FILE:raise ValueError('파일당 512MB 제한')
                filename=Path(filename.replace('\\','/')).name
                dest=staging/uuid.uuid4().hex;dest.write_bytes(b);fs.append({'staging':str(dest),'filename':filename,'department':p.get('department',''),'account':p.get('account','')})
            return self.send(202,jobs.create('upload',p,[{'agency_id':p['agency_id'],'files':fs,'index':0}]))
        if method=='POST' and path=='/api/jobs/collect':
            p=self.body();services.require_scope(p)
            ids=p.get('agency_ids') or [p['agency_id']]
            with db.connect() as c:
                valid={x['id'] for x in db.rows(c,'SELECT id FROM agencies WHERE active=1')}
                ids=[x for x in ids if x in valid]
                if not ids:raise ValueError('활성 대상기관 없음')
                targets=[]
                for aid in ids:
                    eid=services.edition(c,{**p,'agency_id':aid});e=c.execute('SELECT * FROM budget_editions WHERE id=?',(eid,)).fetchone()
                    if p.get('only_missing') and e['collection_status']=='수집완료':continue
                    if p.get('only_failed') and e['collection_status']!='수집오류':continue
                    targets.append({'agency_id':aid,**({'files':p['files'],'index':0} if 'files' in p and len(ids)==1 else {})})
            if not targets:raise ValueError('선택 조건에 해당하는 기관 없음')
            return self.send(202,jobs.create('collect',p,targets))
        if method=='GET' and re.fullmatch(r'/api/jobs/\d+',path):
            jid=int(path.split('/')[-1])
            with db.connect() as c:
                j=c.execute('SELECT * FROM jobs WHERE id=?',(jid,)).fetchone()
                if not j:return self.send(404,{'error':'작업 없음'})
                return self.send(200,{**dict(j),'tasks':db.rows(c,'SELECT t.*,a.name FROM job_tasks t JOIN budget_editions e ON e.id=t.edition_id JOIN agencies a ON a.id=e.agency_id WHERE t.job_id=?',(jid,))})
        if method=='POST' and re.fullmatch(r'/api/jobs/\d+/(pause|resume|cancel|retry)',path):
            _,_,_,jid,action=path.split('/');return self.send(200,jobs.control(int(jid),action))
        if method=='PATCH' and re.fullmatch(r'/api/editions/\d+',path):
            services.confirm_manifest(int(path.split('/')[-1]),self.body());return self.send(200,{'ok':True})
        if method=='POST' and path=='/api/editions':
            with db.connect() as c:eid=services.edition(c,self.body())
            return self.send(200,{'id':eid})
        if method=='POST' and path=='/api/search-runs':return self.send(200,services.search(self.body()))
        if method=='GET' and re.fullmatch(r'/api/search-runs/\d+/hits',path):
            rid=int(path.split('/')[-2])
            with db.connect() as c:
                return self.send(200,{'hits':services.hits(c,rid),'agencies':db.rows(c,'SELECT s.*,a.name,e.collection_status,e.analysis_status FROM search_run_agencies s JOIN budget_editions e ON e.id=s.edition_id JOIN agencies a ON a.id=e.agency_id WHERE s.run_id=?',(rid,))})
        if method=='PATCH' and re.fullmatch(r'/api/projects/\d+',path):return self.send(200,services.review(int(path.split('/')[-1]),self.body()))
        if method=='POST' and path=='/api/keywords':
            p=self.body();terms=p['terms']
            with db.connect() as c:
                c.execute('DELETE FROM keywords WHERE set_id=1')
                for term in terms:
                    if term['term'].strip():c.execute('INSERT OR IGNORE INTO keywords(set_id,term,enabled) VALUES(1,?,?)',(term['term'].strip(),int(bool(term.get('enabled',True)))))
                c.execute('UPDATE keyword_sets SET version=version+1,options=? WHERE id=1',(db.dumps(p.get('options',{})),))
            return self.send(200,{'ok':True})
        if method=='GET' and re.fullmatch(r'/api/items/\d+',path):
            iid=int(path.split('/')[-1])
            with db.connect() as c:
                it=c.execute('SELECT * FROM budget_items WHERE id=?',(iid,)).fetchone()
                if not it:return self.send(404,{'error':'항목 없음'})
                pg=c.execute('SELECT * FROM document_pages WHERE document_id=? AND page=?',(it['document_id'],it['page'])).fetchone()
                return self.send(200,{'item':dict(it),'page':dict(pg),'history':db.rows(c,'SELECT * FROM audit_logs WHERE entity_id=? ORDER BY id DESC',(str(iid),))})
        if method=='GET' and re.fullmatch(r'/api/documents/\d+/(source|preview)',path):
            did=int(path.split('/')[-2]);action=path.split('/')[-1]
            with db.connect() as c:d=c.execute('SELECT * FROM documents WHERE id=?',(did,)).fetchone()
            if not d:return self.send(404,{'error':'문서 없음'})
            f=Path(d['local_path'])
            if not f.resolve().is_relative_to((db.DATA/'originals').resolve()):raise ValueError('원본 경로 오류')
            if action=='source':return self.send(200,f.read_bytes(),'application/pdf' if d['doc_type']=='pdf' else 'application/octet-stream',None if d['doc_type']=='pdf' else d['filename'])
            if d['doc_type']!='pdf':raise ValueError('이미지 미리보기는 PDF만 지원. 다른 형식은 원문 행과 원본 다운로드를 확인하세요.')
            import fitz
            pn=int(q.get('page',['1'])[0]);iid=int(q.get('item',['0'])[0])
            with fitz.open(f) as doc:
                if not 1<=pn<=len(doc):raise ValueError('페이지 범위 오류')
                page=doc[pn-1]
                if iid:
                    with db.connect() as c:it=c.execute('SELECT * FROM budget_items WHERE id=? AND document_id=? AND page=?',(iid,did,pn)).fetchone()
                    if it:
                        bbox=json.loads(it['bbox_or_locator']).get('bbox')
                        if bbox:
                            annot=page.add_rect_annot(fitz.Rect(bbox));annot.set_colors(stroke=(1,.3,0));annot.update()
                return self.send(200,page.get_pixmap(matrix=fitz.Matrix(1.4,1.4)).tobytes('png'),'image/png')
        if method=='POST' and path=='/api/exports':
            p=self.body();out=exporter.export(int(p['run_id']),bool(p.get('all_results')),bool(p.get('serial')),bool(p.get('strict_vat')))
            return self.send(200,{'url':'/api/download/export/'+out.name})
        if method=='POST' and path=='/api/backup':
            self.body();out=backup.backup();return self.send(200,{'url':'/api/download/backup/'+out.name})
        if method=='GET' and path.startswith('/api/download/'):
            _,_,_,kind,name=path.split('/');folder={'export':'exports','backup':'backups'}.get(kind)
            if not folder:raise ValueError('다운로드 종류 오류')
            directory=db.DATA/folder
            f=directory/name
            if not f.resolve().is_relative_to(directory.resolve()) or not f.is_file():return self.send(404,{'error':'파일 없음'})
            return self.send(200,f.read_bytes(),'application/octet-stream',name)
        if method=='GET' and path=='/api/logs':
            with db.connect() as c:return self.send(200,db.rows(c,'SELECT * FROM audit_logs ORDER BY id DESC LIMIT 300'))
        self.send(404,{'error':'경로 없음'})

def main():
    import argparse
    p=argparse.ArgumentParser()
    p.add_argument('--port',type=int,default=8000)
    p.add_argument('--bind',choices=('127.0.0.1','0.0.0.0'),default='127.0.0.1')
    p.add_argument('--no-worker',action='store_true')
    p.add_argument('--web-origin')
    p.add_argument('--web-username',default='budget')
    p.add_argument('--web-password-file',type=Path)
    args=p.parse_args()
    web_login=None
    web_host=None
    env_password=os.environ.get('BUDGET_WEB_PASSWORD')
    if args.bind!='127.0.0.1' or args.web_origin or args.web_password_file or env_password:
        origin=urlsplit(args.web_origin or '')
        if origin.scheme!='https' or not origin.hostname or origin.netloc!=origin.hostname or origin.path or origin.query or origin.fragment:
            p.error('--web-origin에는 https://호스트 형식의 주소가 필요합니다.')
        if not (args.web_password_file or env_password) or not os.environ.get('BUDGET_DATA_DIR'):
            p.error('웹 실행에는 비밀번호와 전용 BUDGET_DATA_DIR이 필요합니다.')
        if not re.fullmatch(r'[A-Za-z0-9_.-]+',args.web_username):
            p.error('웹 아이디에는 영문, 숫자, 밑줄, 점, 하이픈을 사용할 수 있습니다.')
        password=args.web_password_file.read_text(encoding='ascii').strip() if args.web_password_file else env_password
        if not password.isascii() or len(password)<4:
            p.error('웹 비밀번호는 영문, 숫자 또는 특수문자를 사용해 4자 이상으로 설정해야 합니다.')
        web_login=WebLogin(args.web_username,password)
        web_host=origin.hostname
    db.init();stop=threading.Event()
    if not args.no_worker:threading.Thread(target=jobs.worker,args=(stop,),daemon=True).start()
    server=ThreadingHTTPServer((args.bind,args.port),Handler)
    server.web_origin=args.web_origin
    server.web_host=web_host
    server.web_login=web_login
    print(f'예산서 검색: http://127.0.0.1:{args.port} / Ctrl+C 종료',flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:stop.set();server.server_close()

if __name__=='__main__':main()
