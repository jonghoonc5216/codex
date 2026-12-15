import json
import threading
import time
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer
import pytest
from app import db,services,jobs,collectors,backup,main
from test_core import isolated,budget,params,run,hs

def test_T09_HTTP_error_never_unpublished(monkeypatch):
    monkeypatch.setattr(collectors,'discover',lambda a,p: (_ for _ in ()).throw(ValueError('HTTP 403')))
    job=jobs.create('collect',params(),[{'agency_id':'boseong'}]);stop=threading.Event();t=threading.Thread(target=jobs.worker,args=(stop,));t.start()
    try:
        for _ in range(60):
            with db.connect() as c:j=c.execute('SELECT * FROM jobs WHERE id=?',(job['id'],)).fetchone()
            if j['status']=='오류':break
            time.sleep(.05)
        with db.connect() as c:e=c.execute('SELECT * FROM budget_editions').fetchone()
        assert e['collection_status']=='수집오류' and e['collection_status']!='미공개 확인'
    finally:stop.set();t.join(3)

def test_T14_restart_checkpoints_and_pause_retry(monkeypatch,tmp_path):
    staging=tmp_path/'staged';staging.write_bytes(budget())
    job=jobs.create('upload',params(),[{'agency_id':'boseong','files':[{'staging':str(staging),'filename':'a.xlsx'}],'index':0}])
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks').fetchone())
    assert jobs.task_work(task)
    with db.connect() as c:
        c.execute("UPDATE job_tasks SET status='실행중'");c.execute("UPDATE jobs SET status='실행중'")
    stop=threading.Event();t=threading.Thread(target=jobs.worker,args=(stop,));t.start()
    try:
        for _ in range(60):
            with db.connect() as c:status=c.execute('SELECT status FROM jobs').fetchone()[0]
            if status=='완료':break
            time.sleep(.05)
        assert status=='완료'
        with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==1
        assert jobs.control(job['id'],'pause')['status']=='일시중지'
        assert not jobs.allowed(job['id'])
        assert jobs.control(job['id'],'resume')['status']=='완료'
        assert jobs.control(job['id'],'cancel')['status']=='취소'
    finally:stop.set();t.join(3)

def test_T14_interrupt_during_analysis_resumes_stored_original(monkeypatch):
    from app import parsers
    b=budget()
    with monkeypatch.context() as m:
        def interrupted(*args,**kw):raise KeyboardInterrupt('simulated process interruption')
        m.setattr(parsers,'parse',interrupted)
        with pytest.raises(KeyboardInterrupt):services.ingest(b,'interrupted.xlsx',params())
    with db.connect() as c:assert c.execute('SELECT parse_status FROM documents').fetchone()[0]=='분석중'
    d=services.ingest(b,'interrupted.xlsx',params())
    assert d['parse_status']=='분석완료'
    with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==1
    assert len(hs(run()))==6

@pytest.mark.parametrize('url',['http://127.0.0.1/x','http://localhost/x','http://169.254.169.254/','file:///C:/x','https://example.com:8443/x','http://user:password@example.com'])
def test_SSRF_private_schemes_credentials_ports(url):
    with pytest.raises(ValueError):collectors.validate_url(url)

def test_backup_portable_restore(tmp_path):
    services.ingest(budget(),'a.xlsx',params());out=backup.backup();dest=tmp_path/'restored';backup.restore(out,dest)
    import sqlite3
    with sqlite3.connect(dest/'budget.sqlite3') as c:path=c.execute('SELECT local_path FROM documents').fetchone()[0]
    assert __import__('pathlib').Path(path).is_file()
    with pytest.raises(ValueError):backup.restore(out,dest)

@pytest.fixture
def http_server():
    s=ThreadingHTTPServer(('127.0.0.1',0),main.Handler);t=threading.Thread(target=s.serve_forever,daemon=True);t.start()
    base=f'http://127.0.0.1:{s.server_port}'
    def request(path,p=None,method='GET',token=True,ctype=None):
        data=json.dumps(p).encode() if p is not None and not isinstance(p,bytes) else p
        headers={'Content-Type':ctype or 'application/json'}
        if token:headers['X-Budget-Token']=main.TOKEN
        with urllib.request.urlopen(urllib.request.Request(base+path,data=data,headers=headers,method=method),timeout=10) as r:return r.status,r.read(),r.headers
    yield request
    s.shutdown();s.server_close();t.join()

def test_HTTP_end_to_end_upload_search_source_review_export(http_server,tmp_path):
    req=http_server
    assert req('/')[0]==200
    assert json.loads(req('/api/state')[1])['token']
    boundary='BudgetTestBoundary'
    data=b'--'+boundary.encode()+b'\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n'+json.dumps(params()).encode()+b'\r\n--'+boundary.encode()+b'\r\nContent-Disposition: form-data; name="files"; filename="test.xlsx"\r\nContent-Type: application/octet-stream\r\n\r\n'+budget()+b'\r\n--'+boundary.encode()+b'--\r\n'
    j=json.loads(req('/api/documents/upload',data,'POST',ctype='multipart/form-data; boundary='+boundary)[1]);assert j['id']
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks').fetchone())
    assert jobs.task_work(task)
    p={**params(),'terms':['실시설계'],'agency_ids':['boseong']}
    r=json.loads(req('/api/search-runs',p,'POST')[1]);h=json.loads(req(f'/api/search-runs/{r["id"]}/hits')[1])['hits'][0]
    assert h['amount_krw']==80000000
    assert req(f'/api/documents/{h["document_id"]}/source')[1].startswith(b'PK')
    assert '직접확인' in req(f'/api/items/{h["id"]}')[1].decode()
    assert req(f'/api/projects/{h["id"]}',{'review_status':'채택'},'PATCH')[0]==200
    out=json.loads(req('/api/exports',{'run_id':r['id']},'POST')[1]);assert req(out['url'])[1].startswith(b'PK')
    with pytest.raises(urllib.error.HTTPError) as e:req('/api/search-runs',p,'POST',token=False)
    assert e.value.code==403

def test_T20_PDF_parent_child_direct_amounts_and_overlap(tmp_path):
    import fitz
    d=fitz.open();p=d.new_page(width=600,height=800)
    p.insert_text((40,30),'(단위:천원)',fontname='korea',fontsize=10)
    p.insert_text((330,60),'예산액',fontname='korea',fontsize=10)
    p.insert_text((420,60),'전년도',fontname='korea',fontsize=10)
    p.insert_text((40,100),'파크골프장',fontname='korea',fontsize=10);p.insert_text((350,100),'500,000',fontsize=10)
    p.insert_text((70,125),'파크골프장 실시설계',fontname='korea',fontsize=10);p.insert_text((355,125),'80,000',fontsize=10);p.insert_text((440,125),'50,000',fontsize=10)
    b=d.tobytes();d.close()
    result=services.ingest(b,'hierarchy.pdf',params());assert result['parse_status']=='분석완료'
    h=hs(run(['파크골프장']));assert len(h)==2
    assert h[0]['amount_krw']==500000000 and h[1]['amount_krw']==80000000
    assert all(x['overlap_flag'] for x in h)
