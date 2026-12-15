import json
import pytest
from app import db,registry,publication,collectors,jobs,services
from test_core import isolated,params,budget

def agency():
    with db.connect() as c:return dict(c.execute("SELECT * FROM agencies WHERE id='region-27'").fetchone())

def test_national_master_and_idempotent_migration():
    with db.connect() as c:
        active=db.rows(c,'SELECT * FROM agencies WHERE active=1')
        assert len(active)==243
        assert sum(a['type']=='광역' for a in active)==16
        assert sum(a['type']=='기초' for a in active)==227
        assert all(a['name'] not in ('제주시','서귀포시','완산구','덕진구') for a in active)
        assert any(a['name']=='양구군' for a in active)
        assert {a['name'] for a in active if a['region_code']=='28' and a['type']=='기초'}=={'강화군','옹진군','제물포구','영종구','미추홀구','연수구','남동구','부평구','계양구','서해구','검단구'}
        c.execute("UPDATE agencies SET budget_url='https://custom.go.kr/budget' WHERE id='suncheon'")
    db.init()
    with db.connect() as c:
        assert c.execute('SELECT count(*) FROM agencies WHERE active=1').fetchone()[0]==243
        assert c.execute("SELECT budget_url FROM agencies WHERE id='suncheon'").fetchone()[0]=='https://custom.go.kr/budget'

@pytest.mark.parametrize('files,verified,status',[([],True,'미확인'),([{'url':'https://a.go.kr/a.pdf'}],True,'공개'),([{'url':'https://a.go.kr/a.pdf'}],False,'공개 후보')])
def test_publication_classification_no_documents(monkeypatch,files,verified,status):
    monkeypatch.setattr(collectors,'discover',lambda a,p:dict(candidates=files,verified_scope=verified,note='목록만 확인'))
    monkeypatch.setattr(collectors,'resolve_file',lambda u:pytest.fail('publication must not download documents'))
    assert publication.check(agency(),params(agency_id='region-27'))['status']==status
    with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0

def test_publication_error_does_not_poison_collection(monkeypatch):
    services.ingest(budget(),'saved.xlsx',params(agency_id='region-27'))
    monkeypatch.setattr(collectors,'discover',lambda a,p:(_ for _ in ()).throw(ValueError('HTTP 403')))
    assert publication.check(agency(),params(agency_id='region-27'))['status']=='확인오류'
    with db.connect() as c:assert c.execute('SELECT collection_status FROM budget_editions').fetchone()[0]=='부분수집'

def test_draft_is_collected_as_draft_and_cache_is_year_scoped(monkeypatch):
    files=[dict(url='https://a.go.kr/a.pdf',filename='a.pdf')]
    monkeypatch.setattr(collectors,'discover',lambda a,p:dict(candidates=files if p['approval_status']=='예산안' else [],verified_scope=True,note='공식 목록'))
    for approval in ('확정','예산안'):publication.check(agency(),params(agency_id='region-27',approval_status=approval))
    future=publication.collect_selected(params(fiscal_year=2028,agency_ids=['region-27']))
    with db.connect() as c:
        job=c.execute('SELECT * FROM jobs WHERE id=?',(future['jobs'][0]['id'],)).fetchone()
        assert job['type']=='auto_collect' and json.loads(job['target'])['fiscal_year']==2028
        assert 'files' not in json.loads(c.execute('SELECT checkpoint FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone()[0])
    result=publication.collect_selected(params(agency_ids=['region-27']))
    with db.connect() as c:
        job=c.execute('SELECT * FROM jobs WHERE id=?',(result['jobs'][0]['id'],)).fetchone()
        assert json.loads(job['target'])['approval_status']=='예산안'
        task=c.execute('SELECT * FROM job_tasks WHERE job_id=?',(job['id'],)).fetchone()
        assert json.loads(task['checkpoint'])['files']==files

def test_unverified_candidate_is_checked_by_worker_without_download(monkeypatch):
    monkeypatch.setattr(collectors,'discover',lambda a,p:dict(candidates=[dict(url='https://a.go.kr/a.pdf')],verified_scope=False,note='후보'))
    publication.check(agency(),params(agency_id='region-27'))
    result=publication.collect_selected(params(agency_ids=['region-27']))
    with db.connect() as c:task=dict(c.execute('SELECT * FROM job_tasks WHERE job_id=?',(result['jobs'][0]['id'],)).fetchone())
    with pytest.raises(ValueError,match='자동수집'):jobs.task_work(task)
    with db.connect() as c:assert c.execute('SELECT count(*) FROM documents').fetchone()[0]==0

def test_integrated_region_search_includes_existing_city_without_download():
    services.ingest(budget(),'saved.xlsx',params())
    result=services.search({**params(),'agency_ids':[],'regions':['JG'],'terms':['실시설계']})
    with db.connect() as c:
        assert any(h['agency']=='보성군' for h in services.hits(c,result['id']))

def test_historical_agency_documents_remain_searchable():
    services.ingest(budget(),'historical.xlsx',params(agency_id='region-46',fiscal_year=2025))
    result=services.search({**params(fiscal_year=2025),'agency_ids':['region-46'],'terms':['실시설계']})
    with db.connect() as c:assert len(services.hits(c,result['id']))==1
