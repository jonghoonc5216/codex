import json,time,threading
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import pytest
from app import db,collectors,publication,scoped_links,services,jobs,parsers
from test_core import isolated,params,budget


def test_exact_board_scope_rejects_previous_year_draft_and_unrelated_pdf():
    p=params(approval_status='예산안')
    links=[dict(url='/fileDownload.do?id=1',text='2027년도 예산안(책자).pdf',title='',context='',heading='2027년도 본예산안'),dict(url='/phone.pdf',text='행정전화번호부 미리보기',title='새창',context='',heading='2027년도 본예산안'),dict(url='/old.pdf',text='2026년도 예산안.pdf',title='',context='',heading='2027년도 본예산안')]
    text='<title>본예산(안) - 2027년도 본예산안 | 군청</title>'
    files=scoped_links.attachments(links,text,'https://official.go.kr/board',p)
    assert len(files)==1 and files[0]['filename']=='2027년도 예산안(책자).pdf'
    assert files[0]['scope_evidence']['fiscal_year']==2027
    assert not scoped_links.attachments(links,text,'https://official.go.kr/board',params(approval_status='확정'))


def test_ambiguous_multi_year_row_never_verifies():
    link=dict(url='/a.pdf',text='다운로드',title='',context='2026년 본예산 / 2027년 본예산',heading='')
    assert not scoped_links.attachments([link],'<title>예산정보</title>','https://official.go.kr/budget',params())


def test_listing_response_reused_only_within_one_task(monkeypatch):
    calls=[]
    def network(url,*a,**kw):calls.append(url);return b'<html>budget</html>',{'content-type':'text/html'},url
    monkeypatch.setattr(collectors,'_fetch_uncached',network)
    with collectors.listing_session():
        collectors.fetch('https://official.go.kr/list');collectors.fetch('https://official.go.kr/list')
    assert len(calls)==1
    with collectors.listing_session():collectors.fetch('https://official.go.kr/list')
    assert len(calls)==2
    with collectors.listing_session():
        collectors.fetch('https://official.go.kr/list',session={});collectors.fetch('https://official.go.kr/list',session={})
        collectors.fetch('https://official.go.kr/list',method='POST');collectors.fetch('https://official.go.kr/list',method='POST')
    assert len(calls)==6


def test_listing_deadline_does_not_become_unpublished(monkeypatch):
    monkeypatch.setattr(collectors,'_fetch_uncached',lambda *a,**kw:pytest.fail('network after deadline'))
    with collectors.listing_session(seconds=0),pytest.raises(TimeoutError):collectors.fetch('https://official.go.kr/list')


def test_stream_download_writes_chunks_and_rejects_truncation(monkeypatch,tmp_path):
    import io
    from urllib.parse import urlsplit
    content=b'%PDF-'+b'x'*200000;declared=[len(content)]
    class Response:
        status=200
        def __init__(self):self.stream=io.BytesIO(content)
        def getheaders(self):return [('content-length',str(declared[0]))]
        def read(self,n):assert n<=65536;return self.stream.read(n)
    class Connection:
        def __init__(self,*a,**kw):pass
        def request(self,*a,**kw):pass
        def getresponse(self):return Response()
        def close(self):pass
    monkeypatch.setattr(collectors,'validate_url',lambda u:(urlsplit(u),'8.8.8.8'))
    monkeypatch.setattr(collectors.http.client,'HTTPSConnection',Connection)
    monkeypatch.setenv('BUDGET_REQUEST_INTERVAL','0')
    target=tmp_path/'download';progress=[]
    result,_,_=collectors.fetch('https://official.go.kr/a.pdf',destination=target,attempts=1,progress=lambda d,t:progress.append((d,t)))
    assert isinstance(result,Path) and result.read_bytes()==content and progress[-1]==(len(content),len(content))
    declared[0]+=10
    with pytest.raises(OSError):collectors.fetch('https://official.go.kr/a.pdf',destination=target,attempts=1)
    assert not target.exists()


def test_path_ingest_does_not_read_entire_source_for_format_detection(monkeypatch,tmp_path):
    source=tmp_path/'a.xlsx';source.write_bytes(budget())
    original=Path.read_bytes
    def read(path):
        if path==source:pytest.fail('source copied into memory')
        return original(path)
    monkeypatch.setattr(Path,'read_bytes',read)
    r=services.ingest(source,'a.xlsx',params())
    assert r['items']>0 and r['parse_status']=='분석완료'


def test_official_scope_evidence_does_not_override_wrong_pdf_year(tmp_path):
    import fitz
    path=tmp_path/'a.pdf'
    with fitz.open() as doc:
        pg=doc.new_page();pg.insert_text((40,40),'2026년도 예산안 2027년도 참고',fontname='korea');doc.save(path)
    proof=dict(fiscal_year=2027,budget_type='본예산',revision_no=0,approval_status='예산안',proof='official_explicit_edition')
    with pytest.raises(ValueError,match='연도'):parsers.verify_pdf_scope(path,2027,'본예산',0,source_scope=proof,approval_status='예산안')


def test_scheduler_prioritizes_collection_and_does_not_overlap_same_host():
    p=params()
    one=jobs.create('inspection',p,[{'agency_id':'local-11-강남구'}])
    two=jobs.create('collect',p,[{'agency_id':'region-27'}])
    with db.connect() as c:
        c.execute('BEGIN IMMEDIATE');claimed=jobs.claim_task(c,set(),set())
        assert claimed[0]['job_id']==two['id']
    with db.connect() as c:
        assert jobs.claim_task(c,{'local-11-강남구'},set()) is None


def test_worker_parallel_limit_and_pause_error_accounting(monkeypatch):
    ids=['local-11-강남구','local-11-강동구','local-11-강서구','local-11-관악구']
    job=jobs.create('inspection',params(),[{'agency_id':a} for a in ids])
    guard=threading.Lock();active=[0];peak=[0]
    def work(task):
        with guard:active[0]+=1;peak[0]=max(peak[0],active[0])
        time.sleep(.12)
        with guard:active[0]-=1
        return True
    monkeypatch.setattr(jobs,'task_work',work);monkeypatch.setenv('BUDGET_WORKERS','4')
    stop=threading.Event();thread=threading.Thread(target=jobs.worker,args=(stop,));thread.start()
    try:
        for _ in range(100):
            with db.connect() as c:status=c.execute('SELECT status FROM jobs WHERE id=?',(job['id'],)).fetchone()[0]
            if status=='완료':break
            time.sleep(.03)
        assert status=='완료' and 2<=peak[0]<=4
    finally:stop.set();thread.join(4)


def test_worker_serializes_same_host(monkeypatch):
    ids=['local-11-강남구','local-11-강동구']
    with db.connect() as c:
        for aid in ids:c.execute('UPDATE agencies SET budget_url=? WHERE id=?',('https://same.go.kr/budget',aid))
    job=jobs.create('inspection',params(),[{'agency_id':a} for a in ids]);active=[0];peak=[0];guard=threading.Lock()
    def work(task):
        with guard:active[0]+=1;peak[0]=max(peak[0],active[0])
        time.sleep(.08)
        with guard:active[0]-=1
        return True
    monkeypatch.setattr(jobs,'task_work',work)
    stop=threading.Event();thread=threading.Thread(target=jobs.worker,args=(stop,));thread.start()
    try:
        for _ in range(100):
            with db.connect() as c:status=c.execute('SELECT status FROM jobs WHERE id=?',(job['id'],)).fetchone()[0]
            if status=='완료':break
            time.sleep(.03)
        assert status=='완료' and peak[0]==1
    finally:stop.set();thread.join(4)



def test_file_analysis_is_serialized_even_with_parallel_institution_tasks(monkeypatch):
    ids=['local-11-강남구','local-11-강동구'];tasks=[]
    for aid in ids:
        job=jobs.create('collect',params(),[{'agency_id':aid,'files':[{'url':'https://official.go.kr/'+aid+'.xlsx','filename':'a.xlsx'}],'index':0}])
        with db.connect() as c:tasks.append(dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone()))
    monkeypatch.setattr(collectors,'download_candidate',lambda f,progress=None:(b'fixture',{},f['url']))
    active=[0];peak=[0];guard=threading.Lock()
    def ingest(*a,**kw):
        with guard:active[0]+=1;peak[0]=max(peak[0],active[0])
        time.sleep(.1)
        with guard:active[0]-=1
        return {'parse_status':'분석완료'}
    monkeypatch.setattr(services,'ingest',ingest)
    with ThreadPoolExecutor(max_workers=2) as pool:assert all(pool.map(jobs.task_work,tasks))
    assert peak[0]==1


def test_daegu_form_reused_for_both_approvals_but_not_later_download(monkeypatch):
    from app import daegu
    calls=[]
    raw=b'<h4>2027'+ '년 예산'.encode()+b'</h4><input name="CSRFToken" value="fresh">'
    monkeypatch.setattr(collectors,'fetch',lambda u,*a,**kw:(calls.append(u) or raw,{},u))
    with collectors.listing_session():
        daegu.load(2027,'A');daegu.load(2027,'A')
    assert len(calls)==1
    daegu.load(2027,'A');assert len(calls)==2



def test_stale_verified_listing_does_not_override_new_requested_edition(monkeypatch):
    a_id='region-27'
    monkeypatch.setattr(collectors,'discover',lambda a,p:dict(verified_scope=True,candidates=[{'url':'https://a.go.kr/2027.pdf','filename':'a.pdf'}]))
    with db.connect() as c:a=dict(c.execute('SELECT * FROM agencies WHERE id=?',(a_id,)).fetchone())
    publication.check(a,params(agency_id=a_id,approval_status='예산안'))
    with db.connect() as c:c.execute("UPDATE publication_checks SET checked_at='2026-01-01T00:00:00+00:00'")
    result=publication.collect_selected(params(agency_ids=[a_id],approval_status='확정'))
    with db.connect() as c:assert c.execute('SELECT type FROM jobs WHERE id=?',(result['jobs'][0]['id'],)).fetchone()[0]=='auto_collect'
